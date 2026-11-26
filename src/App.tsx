import {
  Suspense,
  lazy,
  useState,
  useEffect,
  useCallback,
  useRef,
  useMemo,
  useLayoutEffect,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  BrowserRouter,
  Routes,
  Route,
  Outlet,
  useOutletContext,
  useNavigate,
  useLocation,
} from "react-router";
import { Plus, X } from "lucide-react";
import { AppSettingsMenu } from "@/components/AppSettingsMenu";
import { Button } from "@/components/ui/button";
import { ChromeRow, ChromeShell } from "@/components/ChromeRow";
import type { SettingsSection } from "@/lib/settingsSections";
import { isTauri } from "@tauri-apps/api/core";
import { listenPage } from "@/lib/pageEvents";
import { noteSpaceShown } from "@/lib/pictureVersions";
import { getFileName, getNavigationLabel } from "@/lib/displayTitle";
import {
  SIDEBAR_KEY_COMMAND_EVENT,
  SPACE_LEAD_CHANGED_EVENT,
  TAB_GO_EVERYTHING_EVENT,
  TAB_HISTORY_GO_EVENT,
  TAB_REFRESH_REQUESTED_EVENT,
  TAB_SPACE_FORGOTTEN_EVENT,
  WINDOW_SIDEBAR_CHANGED_EVENT,
  afterTwoFrames,
  createTabViewReporter,
  isAuthorPlaceKey,
  locationCollection,
  placeKey,
  tabLocationFromPath,
  tabLocationPath,
  takeLegacyTabState,
  type TabViewReporter,
} from "@/lib/tabPage";
import {
  TAB_VISIBILITY_CHANGED_EVENT,
  pauseTabMedia,
  setTabVisible,
} from "@/lib/tabVisibility";
import {
  EMPTY_PLACE_HISTORY,
  historyDirections,
  recordPlace,
  samePlace,
  settlePlace,
  stepPlace,
  type Place,
  type PlaceHistory,
} from "@/lib/placeHistory";
// The tab bar's own reading of ⌃Tab and ⌃⇧Tab from the command registry:
// both pages of a window answer them the same way (SPEC_TABS.md, В57).
import { adjacentTabDirection } from "@/lib/adjacentTab";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDndContext,
  useDroppable,
  useSensor,
  useSensors,
  type DragStartEvent,
  type DragEndEvent,
  type Modifier,
} from "@dnd-kit/core";
import {
  tagRowDropAnimation,
  TAG_ROW_OVERLAY_MODIFIERS,
} from "@/lib/tagRowDragOverlay";
import {
  applyPendingTagOrder,
  collectionMove,
  enqueueCollectionMove,
  keyboardMoveTarget,
  type CollectionMove,
} from "@/lib/collectionOrder";
import { collectionRefLabel } from "@/lib/collections";
import {
  DELETE_COLLECTION_FAILED_TITLE,
  DELETE_COLLECTION_KEPT_LINKS_TITLE,
  DELETE_COLLECTION_NOTHING_CHANGED,
  DELETE_ELEMENT_FAILED_TITLE,
  deleteCollectionKeptLinksText,
} from "@/lib/deleteFailure";
import { NOTIFICATION_BOTTOM_VAR, publishNotificationBottom } from "@/lib/notificationPlacement";
import { reconcileBlocks } from "@/lib/blockIdentity";
import { prepareArrivingElements } from "@/lib/layoutGeneration";
import { feedElementIds } from "@/components/grid/feedIndex";
import { refreshPageLimit } from "@/lib/gridPaging";
import { MASONRY_MIN_COLUMN_COUNT } from "@/lib/masonryLayout";
import {
  createFeedPatchQueue,
  feedPatchAnnounces,
  takeOwnFeedChanges,
  type FeedPatchOutcome,
  type FeedPatchQueue,
  type FeedPatchRequest,
} from "@/lib/feedChanges";
import { applyFeedPatch, feedPatchEnd } from "@/lib/feedPatch";
import { APP_MAIN_MIN_WIDTH_PX, APP_MIN_WIDTH_PX } from "@/lib/appLayout";
import { sidebarWidthHost } from "@/lib/sidebarWidth";
import { topRowCard, topRowShowsPlace, type TopRowCardView } from "@/lib/topRowPath";
import { CARD_VIEW_STORAGE_KEY, PEEK_WIDTH_STORAGE_KEY, getCardView, offersPeekCollapse, openCardView, reloadCardView, reloadPeekWidth, setCardView, type CardView } from "@/lib/cardView";
import { lastPeekInput, peekAreaHoldsWindow, peekOpeningFrom, type CardPeekExit } from "@/lib/cardPeek";
import { listenPeekInput } from "@/lib/cardPeekSource";
import { nativeMenuCommandIsKey, noteNativeMenuCommand, notePointerCommand } from "@/lib/motionInput";
import { cn } from "@/lib/utils";
import { commandById } from "@/lib/commandRegistry";
import { EDGE_FADE_WIDTH, createRightFadeMaskStyle } from "@/lib/edgeFade";
import { createParamsForClipboardPayload } from "@/lib/pasteImport";
import { BAR_HIDE_PRIORITIES } from "@/lib/bottomBarOverflow";
import {
  isDetailShortcutBlockedTarget,
  isEditableKeyboardTarget,
  isOverlayKeyboardTarget,
} from "@/lib/keyboardTargets";
import {
  buildSidebarSearchNavigationRows,
  SIDEBAR_ALL_ROW_KEY,
  sidebarRowKeyToRoute,
} from "@/lib/sidebarSearch";
import { SEARCH_INPUT_SUPPRESSION_PROPS } from "@/lib/searchInputSuppression";
import { useSidebarRowFit } from "@/hooks/useSidebarRowFit";
import {
  BOTTOM_ACTION_BAR_HIDDEN_STORAGE_KEY,
  getStoredBottomActionBarHidden,
} from "@/lib/bottomActionBarVisibility";
import { DENSITY_STORAGE_KEY, applyDensity, getStoredDensity } from "@/lib/density";
import {
  FEED_SHOW_STORAGE_KEY,
  FEED_SORT_STORAGE_KEY,
  getFeedDisplay,
  reloadFeedDisplay,
  useFeedDisplay,
} from "@/lib/feedDisplay";
import {
  CONTENT_FONT_STORAGE_KEY,
  INTERFACE_FONT_STORAGE_KEY,
  applyContentFont,
  applyInterfaceFont,
  getStoredContentFont,
  getStoredInterfaceFont,
} from "@/lib/fontChoice";
import {
  CARD_RADIUS_STORAGE_KEY,
  applyCardRadius,
  getStoredCardRadius,
} from "@/lib/cardRadius";
import {
  useNativeWindowChromeSurface,
  type NativeWindowChromeSurfaceToken,
} from "@/lib/nativeWindowChromeSurface";
import { Input } from "@/components/ui/input";
import { CardPointMenuHost, type CardPointMenuHandle } from "@/components/CardHoverMenu";
import type { ChromeNameFieldHandle } from "@/components/ChromeNameField";
import { afterMenuCloses } from "@/lib/openMenus";
import { MainSecondaryTopBar } from "@/components/MainSecondaryChrome";
import { CardPeek, CardPeekArea, CardPeekPlate, type CardPeekOpening } from "@/components/CardPeek";
import { DetailView, useDetailPreload } from "@/components/DetailView";
import type { RelatedKeys } from "@/hooks/useDetailPanelRowKeys";

function baseRelatedNoteSlug(target: string): string {
  return target.split("#", 1)[0] ?? target;
}

/// The part of a note's link after its first `#` (`Heading`, `A#B`,
/// `^block`): the place the opened card scrolls to (SPEC_READING_MODE.md,
/// Ч11.8).
function relatedNoteSubpath(target: string): string | null {
  const hash = target.indexOf("#");
  if (hash === -1) return null;
  const subpath = target.slice(hash + 1).trim();
  return subpath || null;
}

function blockMarkdownPath(vaultPath: string, slug: string): string {
  return `${vaultPath.replace(/\/+$/, "")}/${slug.replace(/^\/+/, "")}.md`;
}

/// Keys come from the command registry, the user's rebinding included: a
/// rebound command no longer answers its old chord (SPEC_AUDIT_FIXES.md, Ф11).
function commandPressed(id: string, e: KeyboardEvent): boolean {
  return commandById(id).matches?.(e) ?? false;
}

function historyDirectionForShortcut(e: KeyboardEvent): -1 | 1 | null {
  if (commandPressed("history-back", e)) return -1;
  if (commandPressed("history-forward", e)) return 1;
  return null;
}

/// How long a preview for a card the feed has not loaded yet is remembered:
/// long enough to cover a feed read in flight, short enough that cards paged
/// in much later, read after their preview, are not read twice.
const UNSEEN_PREVIEW_WINDOW_MS = 10_000;
const UNSEEN_PREVIEW_LIMIT = 500;

function rememberUnseenPreview(unseen: Map<string, number>, slug: string, now: number) {
  unseen.delete(slug);
  unseen.set(slug, now);
  // A cold-start sweep reports previews for cards far off screen: keep the
  // newest few hundred, the only ones a read in flight can bring.
  while (unseen.size > UNSEEN_PREVIEW_LIMIT) {
    const oldest = unseen.keys().next().value;
    if (oldest === undefined) break;
    unseen.delete(oldest);
  }
}

/** Pin the DragOverlay so the cursor tip sits just outside the top-left corner. */
const snapToCursor: Modifier = ({ activatorEvent, draggingNodeRect, transform }) => {
  if (!activatorEvent || !draggingNodeRect) return transform;
  const e = activatorEvent as PointerEvent;
  const INSET = 4; // cursor tip peeks past the border-radius
  return {
    ...transform,
    x: transform.x + (e.clientX - draggingNodeRect.left) - INSET,
    y: transform.y + (e.clientY - draggingNodeRect.top) - INSET,
  };
};

/// A card/media/text drag snaps the overlay to the cursor tip and drops with
/// no return flight — the payload lands in a collection, not back in the feed.
/// The collection-row dressing is the opposite and lives in
/// `lib/tagRowDragOverlay` so the audit route measures the same gesture.
const POINT_OVERLAY_MODIFIERS: Modifier[] = [snapToCursor];

const BATCH_TAG_REFRESH_DELAY_MS = 750;
/// How long a refresh waits for more of a burst of outside writes (the
/// watcher's per-file news, a sync pass) before it reads: one read for the
/// burst instead of one per file. News of a committed change does not wait.
const REFRESH_BURST_DEBOUNCE_MS = 2000;
function fetchGridBlocks(
  place: TabLocation,
  // The card the page comes after: the last card of the list on screen, or
  // none for the feed's first cards (SPEC_STORAGE.md, «Страница ленты по
  // ключу»). Its place in the order is its `saved_at` and `slug`.
  after: LightElement | null,
  limit: number,
  // The feed's order, as chosen in the Display panel (SPEC_FEED_DISPLAY.md, Д8).
  order: FeedOrder,
  // Why the page reads, for the read's line in `Mine.log`.
  reason: FeedReadReason,
) {
  const token = after === null ? null : { saved_at: after.saved_at, slug: after.slug };
  return listGridBlocks(place, token, limit, order, reason);
}

import type {
  ClipboardPayload,
  UnavailableVault,
  UnavailableVaultReason,
  DeleteElementMedia,
  DeleteElementPlan,
  DeleteElementsPlan,
  FeedOrder,
  FeedReadReason,
  IndexedElement,
  LightElement,
  MainViewMode,
  TagCount,
  ChannelDto,
  GridSnapshot,
  MediaAssetRef,
  ProjectionRevision,
  ScrollAnchor,
  SidebarLayout,
  SpaceLead,
  SpaceMovedPayload,
  SpaceRename,
  TabBootstrap,
  TabHistoryStep,
  TabLocation,
  TabView,
  ElementDragDrop,
  ElementDragOver,
  ElementTabsConfirm,
  MergeTiming,
  TabVisibility,
  VaultChangedPayload,
} from "@/types";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  getVaultPath,
  getUnavailableVault,
  firstCardMarkerPending,
  completeFirstCardMarker,
  spaceOnboardingPending,
  openVault,
  selectVault,
  startVaultSync,
  recordStartupMilestone,
  type StartupMilestone,
  startStartupMaintenance,
  listGridBlocks,
  readFeedChanges,
  listTaxonomySnapshot,
  createChannel,
  createUntitledChannel,
  deleteChannel,
  moveCollection,
  renameChannel,
  checkCollectionName,
  renameBlockFile,
  checkBlockRename,
  prepareDeleteBlock,
  prepareDeleteBlocks,
  addTag,
  removeTag,
  setBlocksMembership,
  isCollectionNotFound,
  deleteBlock,
  deleteBlocks,
  mergeBlocks,
  getBlock,
  createMediaAssetCard,
  renameMediaAsset,
  deleteMediaAsset,
  deleteSourceVideo,
  removeMediaAssetFromCard,
  extractTextSelection,
  deleteTextSelection,
  sweepVaultThumbnails,
  openSettingsWindow,
  clipperExtensionFolder,
  readClipboardPayload,
  getTabBootstrap,
  activateAdjacentTab,
  openPlace,
  reportTabHistory,
  reportTabView,
  tabPainted,
  setWindowSidebar,
  newTab,
  answerCardTabs,
} from "@/lib/commands";
import { ArticleAudioGatewayProvider } from "@/lib/articleAudioGateway";
import { scheduleAfterNextPaint, whenCardsRendered } from "@/lib/startup";
import { desktopArticleAudioGateway } from "@/lib/articleAudioDesktopGateway";
import { ARTICLE_AUDIO_ENABLED } from "@/lib/featureFlags";
import {
  isDropOnSourceCollection,
  isSidebarThumbnailDragId,
  lightBlockFromIndexed,
  openCollectionDropId,
  openCollectionDropTag,
  resolveBlockDragBlocks,
  resolveBlockDragSlugs,
  uniqueDragSlugs,
  type BlockDragData,
} from "@/lib/blockDrag";
import { sidebarPointerWithin } from "@/lib/sidebarDndCollision";
import {
  clearActiveMineTextSelectionDragPayload,
  getActiveMineTextSelectionDragPayload,
  type MineTextSelectionDragPayload,
} from "@/lib/textSelectionDrag";
import { followNoteRename, isNoteHeldForEditing, noteMissingFromIndex } from "@/lib/noteEditSessions";
import { useSidebarResize } from "@/hooks/useSidebarResize";
import { useSidebarOverlay } from "@/hooks/useSidebarOverlay";
import { useSidebarKeyboardFocus, type FeedKeyboardFocus } from "@/hooks/useSidebarKeyboardFocus";
import { MOVED_BY_KEY_STATE, focusOpenCardRoot, sidebarEnterLabel } from "@/lib/sidebarKeyboardFocus";
import { useTopRowWrap } from "@/hooks/useTopRowWrap";
import { useThumbnailUpgrade } from "@/hooks/useThumbnailUpgrade";
import { useChannelPreviewsEvents } from "@/hooks/useChannelPreviewsEvents";
import { useChromeDragGesture } from "@/hooks/useChromeDragGesture";
import { useStaleDragRecovery } from "@/hooks/useStaleDragRecovery";
import { useProjectionRevisionOwner } from "@/hooks/useProjectionRevisionOwner";
import { useCommandOverrides } from "@/hooks/useCommandOverrides";
import { VaultPicker } from "@/components/VaultPicker";
import { SpaceUnavailable } from "@/components/SpaceUnavailable";
import { CloudRecommendation } from "@/components/CloudRecommendation";
import { FirstCardMarkerCard } from "@/components/FirstCardMarker";
import { NotificationAnchor, NotificationCard } from "@/components/NotificationCard";
import { ActionFailureNotices } from "@/components/ActionFailureNotices";
import { IndexErrorsNotice } from "@/components/IndexErrorsNotice";
import type { MembershipAnswer } from "@/components/CollectionPicker";
import { CollectionNameCheckContext } from "@/hooks/useCollectionNameRefusal";
import { errorMessage } from "@/lib/errorMessage";
import { createElementsInTurn } from "@/lib/createElements";
import { revealInFinder } from "@/lib/systemActions";
import { logTabBarFailure } from "@/lib/tabBarFailure";
import { mediaAssetErrorMessage } from "@/lib/mediaAssetErrors";
import {
  reportActionError,
  reportActionFailure,
  dismissActionFailure,
  membershipFailureTitle,
  createElementsFailureTitle,
  useActionFailures,
  NOTHING_CHANGED,
  CREATE_COLLECTION_FAILED_TITLE,
  MOVE_COLLECTION_FAILED_TITLE,
} from "@/lib/actionFailures";
import {
  IndexingProgress,
  openingStep,
  useIndexingNotice,
  type IndexingCount,
} from "@/components/IndexingProgress";
import { PreviewsPendingContext } from "@/lib/cardPreviewState";
import { VaultSwitcher } from "@/components/VaultSwitcher";
import { TopCollectionSwitcher } from "@/components/TopCollectionSwitcher";
import { Sidebar, SidebarTagRowDragPreview } from "@/components/Sidebar";
import { FadeScrollRow } from "@/components/FadeScrollRow";
import { SidebarOverlay } from "@/components/SidebarOverlay";
import { SidebarResizeHandle } from "@/components/SidebarResizeHandle";
import { VaultConflictsNotice } from "@/components/VaultConflictsNotice";
import { Grid } from "@/components/Grid";
import { GraphView } from "@/components/GraphView";
import { DRAG_STACK_DEPTH, DragCardStackPreview } from "@/components/Card";
import { ActionButton } from "@/components/ActionButton";
import { applyTheme, getStoredTheme, THEME_STORAGE_KEY } from "@/lib/themeMode";
import { MOTION_LEVEL_STORAGE_KEY, reloadMotionLevel, roleMs, type MotionOptions } from "@/lib/motion";
import { lastInputIsKey } from "@/lib/motionInput";
import {
  useHeldPastImagePreview,
  useImagePreviewCommands,
  type PreviewCommandInput,
} from "@/hooks/useImagePreviewCommands";
import { flipWindowButtonStyleHere } from "@/lib/buttonStyle";
import { ButtonStyleNotice } from "@/components/ButtonStyleNotice";
import {
  GRAPH_PREFERENCES_STORAGE_KEY,
  reloadGraphPreferences,
  useGraphPreferences,
  type GraphPreferences,
} from "@/lib/graphPreferences";
import {
  GRAPH_COLLECTION_ENTRY_STORAGE_KEY,
  reloadGraphCollectionEntry,
  useGraphCollectionEntry,
  type GraphCollectionEntry,
} from "@/lib/graphCollectionEntry";
import {
  SETTINGS_CHANGED_EVENT,
  adoptSettingsChange,
  broadcastSettingsChange,
  type SettingsChangedPayload,
} from "@/lib/settingsChanged";
import { RenameBlockDialog } from "@/components/RenameBlockDialog";
import { SearchOverlay } from "@/components/SearchOverlay";
import { DeleteBlockDialog } from "@/components/DeleteBlockDialog";
import { OpenCardTabsDialog } from "@/components/OpenCardTabsDialog";
import { SidebarSearchDropTarget } from "@/components/SidebarSearchDropTarget";
import { useCardDragAcrossWindows, type CardDragAcrossInput } from "@/hooks/useCardDragAcrossWindows";
import { CARD_DRAG_DROP_EVENT, CARD_DRAG_OVER_EVENT, CARD_TABS_CONFIRM_EVENT, collectionRowAt, openCollectionAt, sidebarSearchAt } from "@/lib/remoteCardDrop";
import { SIDEBAR_SEARCH_DROP_ID } from "@/lib/sidebarDndCollision";
import { outsideLook } from "@/lib/outsidePreviewSource";
import { asksBeforeOpening, cardTabsOrder } from "@/lib/cardTabDrop";
import { logMergeTiming } from "@/lib/mergeTiming";
import { DeleteKeptMediaNotice, keptOfferedMedia } from "@/components/DeleteWindowParts";
import type { DeleteSelectionAction } from "@/components/DeleteSelectedCardsDialog";
import {
  ImagePreviewOverlay,
  type ImagePreviewRequest,
} from "@/components/ImagePreviewOverlay";
import { COPY_PATH_FAILED_TITLE, copyTextToClipboard } from "@/lib/clipboard";
import { setCollectionMemberships } from "@/lib/collectionHover";



const DropZone = lazy(async () => {
  const mod = await import("@/components/DropZone");
  return { default: mod.DropZone };
});


const GRID_PAGE_SIZE = 200;
/// Delays before each automatic read after a failed feed read: the route's
/// re-read and the next page each spend their own run of them. The number of
/// entries bounds the retries: a store that keeps failing leaves its error on
/// screen instead of being polled forever (SPEC_AUDIT_FIXES.md, Г4.1, Д1.4).
const FEED_READ_RETRY_DELAYS_MS = [1_000, 4_000, 15_000] as const;
/// The full page held unseen while the card's window goes to it: laid out
/// and loading, so it stands whole in the frame the window hands it over
/// (SPEC_ELEMENT_PEEK.md, О17).
const FULL_PAGE_HELD_STYLE: CSSProperties = { visibility: "hidden" };
/// How many further feed pages a restored tab reads to find the card it was
/// scrolled to before it starts at the top instead (SPEC_TABS.md, В40):
/// GRID_PAGE_SIZE cards each.
const SCROLL_RESTORE_PAGE_LIMIT = 25;
/// `vault-changed`. A command's news names what it renamed (SPEC_TABS.md,
/// В17); the watcher's names nothing, and a preview pass's carries
/// `preview_only` and no renames at all.
type VaultChangedEvent = Omit<VaultChangedPayload, "renames" | "elements"> & {
  renames?: SpaceRename[];
  /** The cards a command changed; absent or `null` when they are not known. */
  elements?: number[] | null;
  preview_only?: boolean;
};

interface VaultSyncStartedEvent {
  path: string;
}

interface VaultSyncProgressEvent {
  path: string;
  processed: number;
  total: number;
}

interface VaultSyncFinishedEvent {
  path: string;
  indexed: number;
  errors: number;
  error: string | null;
}

/** A full preview pass waits or runs for the space. */
interface DerivedPreviewQueuedEvent {
  path: string;
}

/** How far the running full preview pass has come (О13). */
interface DerivedPreviewProgressEvent {
  path: string;
  processed: number;
  total: number;
}

/** No full preview pass waits or runs for the space any more. */
interface DerivedPreviewFinishedEvent {
  path: string;
}

interface BlockAddedEvent {
  slug: string;
  tags: string[];
  is_text: boolean;
}

/** What the backend asks of the page's search: `main` and `sidebar` from the
 *  native menu, `main-button` from the tab bar's search button, a press
 *  (SPEC_MOTION_LEVELS.md, УД4, п. 2). */
type SurfaceSearchShortcutPayload = "main" | "sidebar" | "main-button";
type SurfaceSearchShortcutTarget = "main" | "sidebar";

/** Whether `target` lies in the image preview. Over it the page's commands
 *  still run (SPEC_MEDIA_ASSET_ACTIONS.md, «Команды при открытом просмотре»;
 *  user's decision of 15.11.2026). */
function isImagePreviewTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-image-preview-overlay]") !== null;
}

type MediaAssetDragPayload = {
  type: "media_asset";
  asset: MediaAssetRef & { media_kind: "image" };
  imageSrc?: string;
};

type MediaAssetDragPreview = {
  src: string;
};

type TextSelectionDragPreview = {
  selectedText: string;
};

type PendingCreateChannelDrop =
  | { type: "block"; slug: string }
  | { type: "blocks"; slugs: string[] }
  | { type: "media_asset"; payload: MediaAssetDragPayload }
  | { type: "text_selection"; payload: MineTextSelectionDragPayload };

interface BlockRemovedEvent {
  slug: string;
  tags: string[];
}

interface BlockRenamedEvent {
  old_slug: string;
  new_slug: string;
}

interface ThumbUpdatedEvent {
  path?: string;
  slug: string;
  is_text: boolean;
}

// ─── Root ──────────────────────────────────────────────────────────────────

/// The collection filter dissolves its overflow at the panel's right edge, the
/// same way sidebar row names do, instead of cutting a letter in half.
const SIDEBAR_SEARCH_MASK_STYLE = createRightFadeMaskStyle(EDGE_FADE_WIDTH, 0);

/// Whether a source's error notice is open over the feed, and how the reader
/// closes it. Closing hides that error and does not clear it: the source still
/// owns it. A different error, or the same one after it cleared, opens again.
function useErrorNotice(error: string | null): { open: boolean; dismiss: () => void } {
  const [dismissed, setDismissed] = useState<string | null>(null);
  // Adjusted while rendering, before the stale value can show: an error that
  // cleared forgets that it was closed.
  if (error === null && dismissed !== null) setDismissed(null);
  const dismiss = useCallback(() => setDismissed(error), [error]);
  return { open: error !== null && error !== dismissed, dismiss };
}

/// What a restored tab returns to in its space (SPEC_TABS.md, В40, В78):
/// `view` is applied once the space at `path` opens, and `saved` is what the
/// backend holds, so a view that differs from it is reported. A `null` path
/// is the first space a tab opens from the space picker: the mode stored
/// before tabs waits for it there (В79).
interface TabRestore {
  path: string | null;
  view: TabView;
  saved: TabView;
}


/// What this page needs from the backend as a tab: none for a page that is
/// not a tab (a dev browser route), which then behaves as before tabs.
async function readTabBootstrap(): Promise<TabBootstrap | null> {
  if (!isTauri()) return null;
  try {
    return await getTabBootstrap();
  } catch (error) {
    console.error("[startup] getTabBootstrap:failed", error);
    return null;
  }
}

/// The one-time move of the main view and the sidebar out of localStorage
/// (В79). Only a launch that read no saved windows takes them: the stored
/// mode becomes this tab's and the stored sidebar its window's. The keys go
/// in any case.
function adoptLegacyTabState(bootstrap: TabBootstrap): { view: TabView; sidebar: SidebarLayout } {
  const legacy = takeLegacyTabState();
  if (!bootstrap.fresh_start) return { view: bootstrap.view, sidebar: bootstrap.sidebar };
  const view = legacy.mode !== null ? { ...bootstrap.view, mode: legacy.mode } : bootstrap.view;
  if (legacy.sidebar === null) return { view, sidebar: bootstrap.sidebar };
  void setWindowSidebar(legacy.sidebar).catch((error: unknown) => {
    console.error("Could not move the stored sidebar to the window:", error);
  });
  return { view, sidebar: legacy.sidebar };
}

export function App() {
  const [vaultPath, setVaultPath] = useState<string | null>(null);
  const [unavailablePath, setUnavailablePath] = useState<string | null>(null);
  const [unavailableReason, setUnavailableReason] = useState<UnavailableVaultReason>("missing");
  const [creatingNewSpace, setCreatingNewSpace] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selectionReadSucceeded, setSelectionReadSucceeded] = useState(false);
  // This page as a tab (SPEC_TABS.md); null for a page that is not one.
  const [tab, setTab] = useState<TabBootstrap | null>(null);
  const isTab = tab !== null;
  // Whether this tab leads its space: only the lead does the space's page
  // work and shows its notices (В19). A page that is not a tab always does.
  const [lead, setLead] = useState(true);
  // The sidebar belongs to the window (В56): the bootstrap's, then every
  // `window-sidebar-changed`.
  const [windowSidebar, setWindowSidebarLayout] = useState<SidebarLayout | null>(null);
  // The View menu counts as a key (SPEC_MOTION_LEVELS.md, УД4, п. 1): the
  // backend says so just before the change it makes, which always reaches
  // this page as one of two commands, a new layout or one for the sidebar
  // over the feed. Whichever comes takes the word; the layout keeps it for
  // its motion.
  const sidebarKeyCommandRef = useRef(false);
  const takeSidebarKeyCommand = useCallback(() => {
    const byKey = sidebarKeyCommandRef.current;
    sidebarKeyCommandRef.current = false;
    return byKey;
  }, []);
  const windowSidebarByKeyRef = useRef(false);
  const windowSidebarChangedByKey = useCallback(() => windowSidebarByKeyRef.current, []);
  const [tabRestore, setTabRestore] = useState<TabRestore | null>(null);
  // The first screen of this page is on the page: the backend waits for its
  // frame before it shows the tab (В5).
  const [firstScreenShown, setFirstScreenShown] = useState(false);
  const handleFirstScreen = useCallback(() => setFirstScreenShown(true), []);

  useEffect(() => {
    let cancelled = false;
    const started = performance.now();
    console.info("[startup] getVaultPath:start");
    const bootstrapRead = readTabBootstrap();
    // The tab's bootstrap holds whether or not its space could be read.
    let bootstrapAdopted = false;
    const adoptBootstrap = async (path: string | null) => {
      const bootstrap = await bootstrapRead;
      if (cancelled || bootstrapAdopted || !bootstrap) return;
      bootstrapAdopted = true;
      const adopted = adoptLegacyTabState(bootstrap);
      setTab(bootstrap);
      setLead(bootstrap.lead);
      setWindowSidebarLayout(adopted.sidebar);
      if (path) setTabRestore({ path, view: adopted.view, saved: bootstrap.view });
      else if (adopted.view !== bootstrap.view) setTabRestore({ path: null, view: adopted.view, saved: bootstrap.view });
    };
    getVaultPath()
      .then(async (path) => {
        console.info("[startup] getVaultPath:done", {
          path,
          elapsedMs: Math.round(performance.now() - started),
        });
        await adoptBootstrap(path);
        if (cancelled) return;
        setVaultPath(path);
        // No path may mean two very different things: nothing was ever chosen,
        // or the chosen folder is unreachable at the moment. Only the second
        // deserves an explanation instead of a first-run screen.
        if (!path) {
          const unavailable = await getUnavailableVault();
          if (cancelled) return;
          setUnavailablePath(unavailable?.path ?? null);
          setUnavailableReason(unavailable?.reason ?? "missing");
        }
        setSelectionReadSucceeded(true);
      })
      .catch(async (err) => {
        console.error("[startup] getVaultPath:failed", err);
        await adoptBootstrap(null);
        if (!cancelled) setVaultPath(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    // The legacy keys are taken once: a run cancelled before its answer
    // leaves them to the run that replaces it.
    return () => {
      cancelled = true;
    };
  }, []);

  // The first screen of a tab drew: the backend may show the tab now (В5).
  useEffect(() => {
    if (!isTab || !firstScreenShown) return;
    return afterTwoFrames(() => {
      void tabPainted().catch((error: unknown) => console.error("Could not report the tab's frame:", error));
    });
  }, [firstScreenShown, isTab]);

  // What the backend says about this tab: shown or hidden (В41), its lead
  // role (В19, В20), its window's sidebar (В56) and its space forgotten (В70).
  useEffect(() => {
    if (!isTab) return;
    let cancelPaint: (() => void) | null = null;
    const subscriptions = [
      listenPage<TabVisibility>(TAB_VISIBILITY_CHANGED_EVENT, (event) => {
        const { visible } = event.payload;
        setTabVisible(visible);
        cancelPaint?.();
        cancelPaint = null;
        if (visible) {
          // Shown again: the backend waits for a fresh frame before it hides
          // the tab this one replaces.
          cancelPaint = afterTwoFrames(() => {
            void tabPainted().catch((error: unknown) => console.error("Could not report the tab's frame:", error));
          });
        } else {
          // Nothing plays in a hidden tab, and nothing starts again on show.
          pauseTabMedia();
        }
      }),
      listenPage<SpaceLead>(SPACE_LEAD_CHANGED_EVENT, (event) => setLead(event.payload.lead)),
      listenPage(SIDEBAR_KEY_COMMAND_EVENT, () => {
        // The View menu's item counts as the rule for native menu items
        // says, in its one place (motionInput.ts, NATIVE_MENU_INPUT).
        sidebarKeyCommandRef.current = nativeMenuCommandIsKey();
      }),
      listenPage<SidebarLayout>(WINDOW_SIDEBAR_CHANGED_EVENT, (event) => {
        windowSidebarByKeyRef.current = takeSidebarKeyCommand();
        setWindowSidebarLayout(event.payload);
      }),
      listenPage(TAB_SPACE_FORGOTTEN_EVENT, () => {
        setCreatingNewSpace(false);
        setUnavailablePath(null);
        setTabRestore(null);
        setVaultPath(null);
      }),
    ];
    return () => {
      cancelPaint?.();
      for (const subscription of subscriptions) void subscription.then((stop) => stop());
    };
  }, [isTab, takeSidebarKeyCommand]);

  // ⌃Tab and ⌃⇧Tab show the next and the previous tab of the window from any
  // screen of the page, fields and dialogs included (В55, В57). ⇧⌘] and ⇧⌘[
  // are items of the native menu, which takes them before the page.
  useEffect(() => {
    if (!isTab) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const direction = adjacentTabDirection(event);
      if (direction === null) return;
      event.preventDefault();
      event.stopPropagation();
      // A tab command that failed goes to the log, as one of the tab bar's
      // (SPEC_DEEP_AUDIT.md, «Решения пользователя 14.10.2026»).
      void activateAdjacentTab(direction === "forward").catch((error: unknown) => {
        logTabBarFailure("switch tabs", error);
      });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isTab]);

  // A screen without a space is this page's first screen as soon as it shows.
  const showsSpace = !loading && vaultPath !== null;
  useEffect(() => {
    if (!loading && !showsSpace) setFirstScreenShown(true);
  }, [loading, showsSpace]);

  useEffect(() => {
    if (loading || vaultPath || !isTauri()) return;
    return scheduleAfterNextPaint(() => {
      void recordStartupMilestone("interactive").catch(() => {});
      if (selectionReadSucceeded) {
        void recordStartupMilestone("update_ready").catch(() => {});
      }
      void startStartupMaintenance().catch((error) => {
        console.warn("Startup maintenance could not begin:", error);
      });
    });
  }, [loading, vaultPath, selectionReadSucceeded]);

  // A space switch may originate in another window (settings). The backend
  // broadcasts every select_vault; key={vaultPath} below re-mounts the app.
  // Switches initiated here resolve to the same path — an idempotent set.
  useEffect(() => {
    let cancelled = false;
    const unlisten = listenPage<{ path: string }>("vault-selected", (event) => {
      if (cancelled) return;
      setVaultPath(event.payload.path);
    });
    // The space this tab shows moved and reopened at its new folder
    // (SPEC_VAULT_LIFECYCLE.md, П30; SPEC_TABS.md, В73).
    const unlistenMoved = listenPage<SpaceMovedPayload>("space-moved", (event) => {
      if (cancelled) return;
      setVaultPath(event.payload.path);
    });
    return () => {
      cancelled = true;
      unlisten.then((fn) => fn());
      unlistenMoved.then((fn) => fn());
    };
  }, []);

  // The open space's folder disappeared while the app ran and could not be
  // found beside its old path: show the same screen as at startup
  // (SPEC_VAULT_LIFECYCLE.md, П15). A space found under a new name reopens
  // through "space-moved" above instead. The report names the lost space
  // and counts only while that space is the open one: a loss of A detected
  // after the switch to B leaves B on screen (SPEC_AUDIT_FIXES.md, В2.1).
  // Paths compare as spelled, like every space-scoped event here: the
  // backend reports the path the space was opened with.
  const vaultPathRef = useRef(vaultPath);
  vaultPathRef.current = vaultPath;
  useEffect(() => {
    let cancelled = false;
    const unlisten = listenPage<UnavailableVault>("space-unavailable", (event) => {
      if (cancelled || event.payload.path !== vaultPathRef.current) return;
      setUnavailablePath(event.payload.path);
      setUnavailableReason(event.payload.reason);
      setVaultPath(null);
    });
    return () => {
      cancelled = true;
      unlisten.then((fn) => fn());
    };
  }, []);

  if (loading) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-background">
        <p className="text-base text-muted-foreground">Loading...</p>
      </div>
    );
  }

  if (!vaultPath && unavailablePath && !creatingNewSpace) {
    return (
      <div className="h-screen w-screen">
        <SpaceUnavailable
          path={unavailablePath}
          reason={unavailableReason}
          onReopened={(path) => {
            setUnavailablePath(null);
            setVaultPath(path);
          }}
          onForgotten={() => setUnavailablePath(null)}
          onCreateNew={() => setCreatingNewSpace(true)}
        />
      </div>
    );
  }

  if (!vaultPath) {
    return (
      <VaultPicker
        onVaultSelected={(path) => {
          setCreatingNewSpace(false);
          setUnavailablePath(null);
          setVaultPath(path);
        }}
        onBack={unavailablePath && creatingNewSpace ? () => setCreatingNewSpace(false) : undefined}
      />
    );
  }

  const routedApp = (
    <BrowserRouter>
      <AppWithVault
        key={vaultPath}
        vaultPath={vaultPath}
        onVaultSelected={setVaultPath}
        tabPage={isTab}
        lead={lead}
        windowSidebar={windowSidebar}
        windowSidebarChangedByKey={windowSidebarChangedByKey}
        takeSidebarKeyCommand={takeSidebarKeyCommand}
        restore={tabRestore && (tabRestore.path === null || tabRestore.path === vaultPath) ? tabRestore : null}
        onRestored={() => setTabRestore(null)}
        onFirstScreen={handleFirstScreen}
      />
    </BrowserRouter>
  );

  // With article audio switched off nothing consumes the gateway, so the
  // provider is not mounted either — see ARTICLE_AUDIO_ENABLED.
  return ARTICLE_AUDIO_ENABLED ? (
    <ArticleAudioGatewayProvider gateway={desktopArticleAudioGateway}>
      {routedApp}
    </ArticleAudioGatewayProvider>
  ) : (
    routedApp
  );
}

// ─── Main app (vault selected) ─────────────────────────────────────────────

/** A page that hears no backend command: nothing of its sidebar comes from
 *  the View menu. */
const neverByKey = (): boolean => false;

export function AppWithVault({
  vaultPath,
  onVaultSelected,
  tabPage = false,
  lead = true,
  windowSidebar = null,
  windowSidebarChangedByKey = neverByKey,
  takeSidebarKeyCommand = neverByKey,
  restore = null,
  onRestored,
  onFirstScreen,
}: {
  vaultPath: string;
  onVaultSelected: (path: string) => void;
  /// This page is a tab: it reports its view and opens spaces in new tabs.
  tabPage?: boolean;
  /// This tab leads its space (SPEC_TABS.md, В19).
  lead?: boolean;
  /// The sidebar of this tab's window (В56); null for a page that is not a tab.
  windowSidebar?: SidebarLayout | null;
  /// Whether the window's last layout came from the View menu, which counts
  /// as a key (SPEC_MOTION_LEVELS.md, УД4, п. 1).
  windowSidebarChangedByKey?: () => boolean;
  /// Whether the backend's sidebar command that just came was the View
  /// menu's, and forget it (`sidebar-key-command`).
  takeSidebarKeyCommand?: () => boolean;
  /// What this tab returns to, read once when it mounts (В40).
  restore?: TabRestore | null;
  onRestored?: () => void;
  /// The first route of the space, or its failure, is on screen (В5).
  onFirstScreen?: () => void;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const projectionRevisionOwner = useProjectionRevisionOwner();
  // The bar shows chords: a rebind in Settings re-renders them (Ф11).
  useCommandOverrides();

  const onFirstScreenRef = useRef(onFirstScreen);
  onFirstScreenRef.current = onFirstScreen;
  const onRestoredRef = useRef(onRestored);
  onRestoredRef.current = onRestored;
  // The first reads of the space landed: the feed, the collections, the stats.
  const [initialLoadsDone, setInitialLoadsDone] = useState(false);
  // The view this tab returns to, taken once: later renders hand none.
  const [restoreView] = useState<TabView | null>(() => restore?.view ?? null);
  // What the backend holds for this tab: known for a restored tab only.
  const savedViewRef = useRef<TabView | null>(restore?.saved ?? null);
  // The place is restored before the first route read, so the feed reads the
  // restored collection at once instead of Everything first. A collection
  // that no longer exists sends the tab to Everything once collections are
  // read (В18).
  // A passive effect: the router hears navigation only once its own layout
  // effect has subscribed, after this component's layout effects.
  const placeRestoredRef = useRef(false);
  useEffect(() => {
    if (placeRestoredRef.current) return;
    placeRestoredRef.current = true;
    if (restoreView && restoreView.location.kind !== "everything") {
      navigate(tabLocationPath(restoreView.location), { replace: true });
    }
  }, [navigate, restoreView]);

  // The place the route shows: Everything, a collection or an author's cards
  // (SPEC_ELEMENT_ASSOCIATIONS.md, «Лента автора»). `currentTag` is the
  // collection, if the place is one; reads, caches and history go by place.
  const currentLocation = useMemo(() => tabLocationFromPath(location.pathname), [location.pathname]);
  const currentPlaceKey = placeKey(currentLocation);
  const currentTag = locationCollection(currentLocation);
  // An author's feed is a grid: no graph is drawn for it, and the tab keeps
  // its own mode for the places that have one.
  const onAuthorPlace = currentLocation.kind === "author";

  const [blocks, setBlocks] = useState<LightElement[]>([]);
  // Cards whose action menu is open. While a menu is open its card stays in the
  // feed even if an edit made it fail the current collection filter — the write
  // already happened, only the reflow waits, so the menu does not slide out from
  // under the pointer halfway through a gesture.
  const [heldSlugs, setHeldSlugs] = useState<ReadonlySet<string>>(() => new Set());
  const heldSlugsRef = useRef(heldSlugs);
  heldSlugsRef.current = heldSlugs;
  // Per-slug feed thumbnail cache-buster. A `thumb:updated` event bumps the
  // affected slug so its mounted card re-renders and refetches the regenerated
  // poster/thumbnail (see Grid `thumbVersions`), without invalidating the route
  // cache or refetching the whole scrolled range through IPC.
  const [feedThumbVersions, setFeedThumbVersions] = useState<Map<string, number>>(
    () => new Map(),
  );
  const [totalBlocks, setTotalBlocks] = useState(0);
  const [gridSnapshotIdentity, setGridSnapshotIdentity] = useState<{
    routeKey: string;
    generation: number;
  } | null>(null);
  const [hasMoreBlocks, setHasMoreBlocks] = useState(false);
  const [loadingMoreBlocks, setLoadingMoreBlocks] = useState(false);
  // The id of the latest route load whose answer is on screen. Paging continues
  // the list on screen, so it waits while a newer load is in flight: an offset
  // taken from the previous list (another order, a longer or shorter range)
  // skips or repeats a page (SPEC_FEED_DISPLAY.md, Д8; SPEC_AUDIT_FIXES.md,
  // В5.1). State rather than a ref: applying a load hands the feed a new
  // `loadMoreBlocks`, so a request refused while the load was in flight is
  // asked again against the new list.
  const [appliedRouteLoadId, setAppliedRouteLoadId] = useState(0);
  // The route and order of the list on screen: the next page continues that
  // list in that order (SPEC_AUDIT_FIXES.md, Г4.1).
  const shownListRef = useRef<{ routeKey: string; order: FeedOrder } | null>(null);
  // The pending automatic re-read after a failed route read, and how many of
  // the bounded retries the current failure has spent.
  const gridRetryTimerRef = useRef<number | null>(null);
  const gridRetryAttemptsRef = useRef(0);
  // The same for a failed next page. Kept apart from the route's: a page that
  // keeps failing neither restarts the route's retry nor spends its budget
  // (SPEC_AUDIT_FIXES.md, Д1.4).
  const pageRetryTimerRef = useRef<number | null>(null);
  const pageRetryAttemptsRef = useRef(0);
  // An index pass is over and the feed on screen was read before it: the id of
  // the last route load issued by then, or null. Only a later load reads what
  // the pass found; until one lands the feed counts as indexing, so an old
  // empty snapshot is neither marked as painted nor introduced as an empty
  // space (SPEC_AUDIT_FIXES.md, Б5.4, В5.6).
  const [indexRereadAfterLoadId, setIndexRereadAfterLoadId] = useState<number | null>(null);
  const [tags, setTags] = useState<TagCount[]>([]);
  const [channels, setChannels] = useState<ChannelDto[]>([]);
  // The space's collections were read at least once.
  const [taxonomyLoaded, setTaxonomyLoaded] = useState(false);
  const [bottomActionBarHidden, setBottomActionBarHidden] = useState(
    getStoredBottomActionBarHidden,
  );
  // The graph's Display panel on this page and the Settings window change
  // the same value (SPEC_GRAPH_VIEW.md, «Панель графа»).
  const graphPreferences = useGraphPreferences();
  // Where a collection the graph on screen does not hold enters it, chosen
  // in the Settings window (SPEC_GRAPH_VIEW.md, ВК1–ВК8).
  const graphCollectionEntry = useGraphCollectionEntry();
  // Grid or Graph is the tab's own (SPEC_TABS.md, В78).
  const [mainViewMode, setMainViewMode] = useState<MainViewMode>(() => restoreView?.mode ?? "grid");
  // What the feed area draws: the tab's mode, a grid in an author's feed.
  const feedViewMode: MainViewMode = onAuthorPlace ? "grid" : mainViewMode;
  const [imagePreview, setImagePreview] = useState<ImagePreviewRequest | null>(null);
  // The page's commands over the picture: those whose result shows on this
  // page take the picture away first (user's decision of 15.11.2026).
  const imagePreviewOpen = imagePreview !== null;
  const imagePreviewOpenRef = useRef(imagePreviewOpen);
  imagePreviewOpenRef.current = imagePreviewOpen;
  const { handleRef: imagePreviewHandleRef, runPast: runPastImagePreview } = useImagePreviewCommands(imagePreviewOpen);
  const [isCreatingChannel, setIsCreatingChannel] = useState(false);
  // The create row was opened by ⇧⌘N (SPEC_MOTION_LEVELS.md, С8).
  const [createRowByKey, setCreateRowByKey] = useState(false);
  // Whether the active view holds a focus that Enter would open. The bottom bar
  // shows a command only while it can be used, and Focus has nothing to act on
  // until something is focused.
  // The action lives in a ref and only its presence is state. Holding the
  // function itself in state re-rendered the shell on every focus report, which
  // handed the view a fresh callback, which triggered the next report — a loop
  // that made stepping between collections stutter with both keys and mouse.
  const activateFocusedRef = useRef<(() => void) | null>(null);
  const [hasFocusedItem, setHasFocusedItem] = useState(false);
  const reportKeyboardFocus = useCallback((activate: (() => void) | null) => {
    activateFocusedRef.current = activate;
    setHasFocusedItem(activate !== null);
  }, []);
  // Reported separately from focus: the feed answers ⌘K only under keyboard
  // focus, while Enter also opens an element focused by pointer. The act
  // itself lives in a ref so a press on the bar's Command entry opens the
  // same menu the keystroke would — presence alone is state.
  const cardMenuActivateRef = useRef<(() => void) | null>(null);
  const [feedCardMenuAvailable, setFeedCardMenuAvailable] = useState(false);
  const reportCardMenuCommand = useCallback((activate: (() => void) | null) => {
    cardMenuActivateRef.current = activate;
    setFeedCardMenuAvailable(activate !== null);
  }, []);
  // Selection owns one bar command — clearing itself — and reports it the
  // same way.
  const selectionClearRef = useRef<(() => void) | null>(null);
  // The chrome row's slot the feed portals the selection commands into.
  const [selectionCommandsHost, setSelectionCommandsHost] =
    useState<HTMLDivElement | null>(null);
  // The top row the sidebar's line runs through: the resize handle lays its
  // catch there too.
  const [topRowHost, setTopRowHost] = useState<HTMLDivElement | null>(null);
  // The bar hides whole entries by decided priority when the window narrows.
  // Widths are cached from the last visible render, so a hidden entry keeps
  // its claim and returns the moment there is room again.
  const bottomBarRef = useRef<HTMLDivElement | null>(null);
  // The bar as an element the notice corner follows: it mounts after the
  // page's first commit (the space opens first), and an effect that read the
  // ref once found no bar and never looked again, so notices covered the bar
  // (live case of 14.10.2026).
  const [bottomBarNode, setBottomBarNode] = useState<HTMLDivElement | null>(null);
  const attachBottomBar = useCallback((node: HTMLDivElement | null) => {
    bottomBarRef.current = node;
    setBottomBarNode(node);
  }, []);
  const [hiddenBarEntries, setHiddenBarEntries] = useState<ReadonlySet<string>>(new Set());
  // Overflow is measured, not computed. An arithmetic guess at the free width
  // has to model padding, gaps, the spacer and every fixed child correctly, and
  // one wrong term leaves entries hanging off the edge of the window — which is
  // exactly what happened. `scrollWidth > clientWidth` asks the layout itself.
  // In a narrow window the bar hides nothing: its row scrolls instead
  // (SPEC_NARROW_WINDOW.md, У13).
  const bottomBarScrollsRef = useRef(false);
  const remeasureBottomBar = useCallback(() => {
    const bar = bottomBarRef.current;
    if (!bar) return;
    const slots = Array.from(
      bar.querySelectorAll<HTMLElement>("[data-bar-entry]"),
    );
    if (slots.length === 0) return;

    // Show everything first, so a window that grew gets its entries back.
    for (const slot of slots) slot.style.display = "";
    if (bottomBarScrollsRef.current) {
      setHiddenBarEntries((current) => (current.size === 0 ? current : new Set()));
      return;
    }
    const byPriority = [...slots].sort((a, b) => (
      (BAR_HIDE_PRIORITIES[a.dataset.barEntry ?? ""] ?? Number.MAX_SAFE_INTEGER)
      - (BAR_HIDE_PRIORITIES[b.dataset.barEntry ?? ""] ?? Number.MAX_SAFE_INTEGER)
    ));
    const hidden = new Set<string>();
    for (const slot of byPriority) {
      if (bar.scrollWidth <= bar.clientWidth) break;
      const id = slot.dataset.barEntry;
      if (!id) continue;
      slot.style.display = "none";
      hidden.add(id);
    }

    setHiddenBarEntries((current) => {
      if (current.size === hidden.size && [...hidden].every((id) => current.has(id))) {
        return current;
      }
      return hidden;
    });
  }, []);
  useLayoutEffect(() => {
    const bar = bottomBarRef.current;
    if (!bar) return;
    remeasureBottomBar();
    const observer = new ResizeObserver(() => remeasureBottomBar());
    observer.observe(bar);
    return () => observer.disconnect();
  }, [remeasureBottomBar, bottomActionBarHidden]);
  // Where the bar stands, for what stands above it: notifications keep 16 px
  // over its top edge instead of covering it (DESIGN_SYSTEM.md,
  // «Уведомления», decision of 14.10.2026). Read from the bar's place in the
  // layout against the window, so the frame line under it counts too; no
  // bar, no property, and the corner keeps its window inset.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const bar = bottomBarNode;
    const publish = () => publishNotificationBottom(root, bar, window.innerHeight);
    publish();
    if (!bar) return () => root.style.removeProperty(NOTIFICATION_BOTTOM_VAR);
    const observer = new ResizeObserver(publish);
    observer.observe(bar);
    window.addEventListener("resize", publish);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", publish);
      root.style.removeProperty(NOTIFICATION_BOTTOM_VAR);
    };
  }, [bottomBarNode]);
  // The set of entries changes with state (focus, selection, open element), so
  // the bar is measured again after every commit; the setter ignores a result
  // that did not change.
  useLayoutEffect(() => {
    remeasureBottomBar();
  });
  const [hasSelection, setHasSelection] = useState(false);
  const reportSelectionCommand = useCallback((clear: (() => void) | null) => {
    selectionClearRef.current = clear;
    setHasSelection(clear !== null);
  }, []);
  const [renamingBlock, setRenamingBlock] = useState<LightElement | IndexedElement | null>(null);
  const [selectedBlock, setSelectedBlock] = useState<LightElement | IndexedElement | null>(null);
  const selectedBlockRef = useRef(selectedBlock);
  selectedBlockRef.current = selectedBlock;
  // SPEC_ELEMENT_PEEK.md, О1, О9, О16: the «Element view» the open card
  // stands by, Full page or Peek: the one chosen when it opened, or the one
  // its own button chose since; whether the right part holds the window.
  // From them the view it stands in (`openCardView`); how its window's
  // latest opening began, and how the window goes when it closes.
  const [detailCardView, setDetailCardView] = useState<CardView>("full");
  const detailCardViewRef = useRef(detailCardView);
  detailCardViewRef.current = detailCardView;
  // Whether the right part holds the window, heard always (true until it
  // tells its width, as before the rule); the open card's view follows it
  // while the card is open and keeps it while the card leaves (О16).
  const peekAreaHoldsRef = useRef(true);
  const [detailAreaHolds, setDetailAreaHolds] = useState(true);
  const detailViewInputs = { chosen: detailCardView, areaHolds: detailAreaHolds };
  const detailView = openCardView(detailViewInputs);
  const detailViewRef = useRef(detailView);
  detailViewRef.current = detailView;
  const [peekOpening, setPeekOpening] = useState<CardPeekOpening | null>(null);
  const [peekExit, setPeekExit] = useState<CardPeekExit>("return");
  // SPEC_ELEMENT_PEEK.md, О17: the open card handed between its window
  // and the full page. On the way to the full page (`toFull`) the full page
  // is laid out unseen while the window's edges go to the right part's, and
  // shows in the frame the window hands it over; back to the window
  // (`toWindow`) the full page stays shown until the window stands on its
  // place to take it. The top rows show the view the card is seen in.
  const [cardHandover, setCardHandover] = useState<"toFull" | "toWindow" | null>(null);
  const seenCardView = cardHandover === "toFull" ? "peek" : cardHandover === "toWindow" ? "full" : detailView;
  const peekOpeningSequenceRef = useRef(0);
  // The right part the card's window stands over (SPEC_ELEMENT_PEEK.md, О3).
  const peekAreaRef = useRef<HTMLDivElement>(null);
  // With the window the chosen view, the open card's module is loaded after
  // the first frame, before any card opens (О12).
  // The open card's parts of the build load after the first cards, whatever
  // view the card opens in (SPEC_READING_MODE.md, Ч0.6).
  useDetailPreload();
  // The card menu at a point (the graph's cards, the sidebar's thumbnails):
  // opened through its host's handle, in the menu panel or on the page
  // (SPEC_MENU_WINDOW.md, МО41).
  const cardPointMenuRef = useRef<CardPointMenuHandle>(null);
  const [cardPointMenuOpen, setCardPointMenuOpen] = useState(false);
  const [selectedBlockAnchor, setSelectedBlockAnchor] = useState<string | null>(null);
  const [selectedBlockTags, setSelectedBlockTags] = useState<string[]>([]);
  const [deleteTargetSlug, setDeleteTargetSlug] = useState<string | null>(null);
  const [deletePlan, setDeletePlan] = useState<DeleteElementPlan | null>(null);
  const [deletePlanError, setDeletePlanError] = useState<string | null>(null);
  // Files the delete window offered that the deletion left: another note
  // uses them, as the notes on disk showed.
  const [deleteKeptMedia, setDeleteKeptMedia] = useState<DeleteElementMedia[] | null>(null);
  // Why this tab's `Delete element?` deleted nothing: its window had closed
  // on the press, so the failure is a notice (DESIGN_SYSTEM.md, «Сбой после
  // закрытия окна»).
  const [deleteBlockError, setDeleteBlockError] = useState<string | null>(null);
  // Why this tab's `Delete collection?` stopped, and what it had changed.
  const [deleteCollectionFailure, setDeleteCollectionFailure] = useState<{
    summary: string;
    error: string;
  } | null>(null);
  // The elements a deleted collection's link stayed in: the deletion could
  // not change them (SPEC_DEEP_AUDIT.md, Е1.3).
  const [deleteCollectionKeptLinks, setDeleteCollectionKeptLinks] = useState<{
    label: string;
    slugs: string[];
  } | null>(null);
  const [detailChromeClosing, setDetailChromeClosing] = useState(false);
  const [closingDetailBlock, setClosingDetailBlock] = useState<LightElement | IndexedElement | null>(null);
  const [closingDetailTags, setClosingDetailTags] = useState<string[]>([]);
  const [gridFocusRestore, setGridFocusRestore] = useState<{
    slug: string;
    sequence: number;
  } | null>(null);
  const [searchOverlayOpen, setSearchOverlayOpen] = useState(false);
  // The search opened by a press from over the image preview took its scrim
  // as it stood (SPEC_SEARCH_OVERLAY.md, «Открытие и закрытие»).
  const [searchScrimHandedOver, setSearchScrimHandedOver] = useState(false);
  useEffect(() => {
    if (!searchOverlayOpen) setSearchScrimHandedOver(false);
  }, [searchOverlayOpen]);
  // Query survives the session: reopening shows it selected (SPEC_SEARCH_OVERLAY).
  const [searchOverlayQuery, setSearchOverlayQuery] = useState("");
  // The collection filter is the tab's own too (В78).
  const [sidebarSearchQuery, setSidebarSearchQuery] = useState(() => restoreView?.collection_filter ?? "");
  const sidebarSearchHasValue = sidebarSearchQuery.length > 0;
  const [sidebarSearchFocusSequence, setSidebarSearchFocusSequence] = useState(0);
  const [scrollToTopSignal, setScrollToTopSignal] = useState(0);
  const [sidebarKeyboardNavigationFocus, setSidebarKeyboardNavigationFocus] = useState<{
    rowKey: string;
    sequence: number;
  } | null>(null);
  /// The cards the DragOverlay draws. Empty for a moment when the drag began
  /// on a sidebar thumbnail whose card is not in the feed: it is being read.
  const [activeDragBlocks, setActiveDragBlocks] = useState<LightElement[]>([]);
  /// A card is being dragged, from its first frame: the sidebar takes the drop
  /// before the card a thumbnail carries has been read (SPEC_FRONTEND.md,
  /// «Перетаскивание миниатюры»).
  const [blockDragActive, setBlockDragActive] = useState(false);
  /// The card a card drag took hold of: its title names the tab it would
  /// become over the tab bar (SPEC_TABS.md, В86).
  const [blockDragSlug, setBlockDragSlug] = useState<string | null>(null);
  /// Every card the drag holds, and the page's count of its card drags: the
  /// backend follows each past the window (SPEC_OUTSIDE_WINDOW.md, ПК8).
  const [blockDragSlugs, setBlockDragSlugs] = useState<string[]>([]);
  const [blockDragNumber, setBlockDragNumber] = useState(0);
  const [blockDragFromThumbnail, setBlockDragFromThumbnail] = useState(false);
  /// Counts card drags, so a card read that lands after its drag ended draws
  /// nothing.
  const blockDragSequenceRef = useRef(0);
  const [activeDragTag, setActiveDragTag] = useState<string | null>(null);
  /// Which dressing the DragOverlay wears. Set on drag start and deliberately
  /// NOT reset on drag end: the drop animation outlives the drag state, and
  /// swapping modifiers or dropAnimation mid-flight would cancel it.
  const [overlayDressing, setOverlayDressing] = useState<"row" | "point">("point");
  /// Collection order produced by a drop, shown until the reload confirms it.
  const [pendingTagOrder, setPendingTagOrder] = useState<string[] | null>(null);
  const [activeDragMediaAsset, setActiveDragMediaAsset] = useState<MediaAssetDragPreview | null>(null);
  const [activeDragTextSelection, setActiveDragTextSelection] = useState<TextSelectionDragPreview | null>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const sidebarSearchInputRef = useRef<HTMLInputElement>(null);
  const lastSidebarSearchFocusSequenceRef = useRef(0);
  const sidebarSearchChromeDragGesture = useChromeDragGesture();
  const [detailMenuOpenRequestSequence, setDetailMenuOpenRequestSequence] = useState(0);
  const [detailChromeEntered, setDetailChromeEntered] = useState(false);
  // A key opened or closed the open card: its top rows land at once at every
  // level (SPEC_MOTION_LEVELS.md, УД4, В1). Held until they stand, then
  // dropped, so the pointer's own motions in the rows keep the level.
  const [topRowsByKey, setTopRowsByKey] = useState(false);
  const gridColumnCountRef = useRef(MASONRY_MIN_COLUMN_COUNT);
  const suppressRedirectRef = useRef(false);
  const vaultPathRef = useRef(vaultPath);
  vaultPathRef.current = vaultPath;
  const currentTagRef = useRef(currentTag);
  currentTagRef.current = currentTag;
  const currentLocationRef = useRef(currentLocation);
  currentLocationRef.current = currentLocation;
  const currentPlaceKeyRef = useRef(currentPlaceKey);
  currentPlaceKeyRef.current = currentPlaceKey;
  const blocksRef = useRef(blocks);
  blocksRef.current = blocks;
  const loadRequestIdRef = useRef(0);
  const taxonomyRequestIdRef = useRef(0);
  const routeSnapshotCacheRef = useRef<Map<string, GridSnapshot>>(new Map());
  const gridGenerationRef = useRef<number | null>(null);
  const warmRoutePageBufferRef = useRef<Set<string>>(new Set());
  const paginationRequestRef = useRef<object | null>(null);
  const lastRevalidatedRouteKeyRef = useRef<string | null>(null);
  const refreshTimerRef = useRef<number | null>(null);
  const refreshInFlightRef = useRef(false);
  // When the last queued read began, and when the pending one is due
  // (`performance.now()`): queued reads begin at most once per burst
  // debounce, and news of a change never waits past that (`followSpaceNews`).
  const refreshStartedAtRef = useRef<number | null>(null);
  const refreshDueAtRef = useRef<number | null>(null);
  const detailCloseTimerRef = useRef<number | null>(null);
  const pendingRefreshRef = useRef({
    grid: false,
    taxonomy: false,
    previews: false,
  });
  const [isSyncing, setIsSyncing] = useState(true);
  // Bumped when a sync pass lands: cloud waits may have just repeated, and the
  // Keep Downloaded card re-evaluates on it.
  const [cloudAdviceToken, setCloudAdviceToken] = useState(0);
  // The first index counted out loud (О13); null once the pass lands.
  const [syncProgress, setSyncProgress] = useState<IndexingCount | null>(null);
  // The full preview pass that follows the index, from the moment it is
  // queued until the backend says none is left; its count is null until the
  // pass has counted its cards.
  const [previewPass, setPreviewPass] = useState<{ count: IndexingCount | null } | null>(null);
  // Whether the previews of this space are still being prepared: a full
  // preview pass is queued or running.
  const previewsPending = previewPass !== null;
  // One opening, two phases in order, one notice (О13): notes while the index
  // pass counts, then previews. The notice's delay and hiding span both.
  const indexingStep = openingStep(
    isSyncing ? syncProgress : null,
    previewsPending,
    previewPass?.count ?? null,
  );
  // The notice cannot be closed: it goes when the opening is over (О13).
  const indexingNoticeVisible = useIndexingNotice(indexingStep !== null);
  const leadRef = useRef(lead);
  leadRef.current = lead;
  // A count belongs to the pass that sent it: the next pass starts from none.
  useEffect(() => {
    if (!isSyncing) setSyncProgress(null);
  }, [isSyncing]);
  // The first saved card's slug, while its one-time marker is on screen (О19).
  // Only the lead tab marks it: one marker for the space, not one per tab.
  const [firstCardSlug, setFirstCardSlug] = useState<string | null>(null);
  const firstCardPendingRef = useRef(false);
  useEffect(() => {
    firstCardPendingRef.current = false;
    setFirstCardSlug(null);
    firstCardMarkerPending()
      .then((pending) => {
        firstCardPendingRef.current = pending;
      })
      .catch(() => {});
  }, [vaultPath]);
  const [vaultReady, setVaultReady] = useState(false);
  // Whether this space still owes the empty-feed onboarding (О14, О15); null
  // until the space's own index answers.
  const [spaceOnboardingOwed, setSpaceOnboardingOwed] = useState<boolean | null>(null);
  // The space opened with no finished index: its first pass builds it, and
  // once that pass lands every route reads the new snapshot (Х28).
  const [indexBuiltOnOpen, setIndexBuiltOnOpen] = useState(false);
  const [thumbsRootPath, setThumbsRootPath] = useState<string | null>(null);
  const renderedDragBlocks = useMemo(() => {
    const current = new Map(blocks.map((block) => [block.slug, block]));
    return activeDragBlocks.map((block) => current.get(block.slug) ?? block);
  }, [activeDragBlocks, blocks]);

  const routeKeyFor = useCallback((place: TabLocation) => placeKey(place), []);

  const cancelPendingDetailClose = useCallback(() => {
    if (detailCloseTimerRef.current !== null) {
      window.clearTimeout(detailCloseTimerRef.current);
      detailCloseTimerRef.current = null;
    }
    setDetailChromeClosing(false);
    setClosingDetailBlock(null);
    setClosingDetailTags([]);
  }, []);

  useEffect(() => {
    return () => {
      if (detailCloseTimerRef.current !== null) {
        window.clearTimeout(detailCloseTimerRef.current);
      }
    };
  }, []);

  const requestGridFocusRestore = useCallback((slug: string) => {
    setGridFocusRestore((current) => ({
      slug,
      sequence: (current?.sequence ?? 0) + 1,
    }));
  }, []);

  const openDetailBlock = useCallback((
    block: LightElement | IndexedElement,
    anchor: string | null = null,
    restored = false,
  ) => {
    // A card opening while none is open takes the view chosen now; one that
    // replaces an open card keeps the open card's view (SPEC_ELEMENT_PEEK.md,
    // О1, О2). What opened it decides how its window comes (О10).
    if (selectedBlockRef.current === null) {
      // ↵ in the feed or in the search: the top rows come at once (В1).
      setTopRowsByKey(lastInputIsKey());
      const view = getCardView();
      setDetailCardView(view);
      setDetailAreaHolds(peekAreaHoldsRef.current);
      setPeekExit("return");
      if (view === "peek") {
        peekOpeningSequenceRef.current += 1;
        setPeekOpening({
          sequence: peekOpeningSequenceRef.current,
          slug: block.slug,
          from: peekOpeningFrom(lastPeekInput(), block.slug, performance.now()),
          restored,
        });
      }
    }
    cancelPendingDetailClose();
    cardPointMenuRef.current?.close();
    setSelectedBlockAnchor(anchor);
    setSelectedBlock(block);
  }, [cancelPendingDetailClose]);

  const openCardActionsMenu = useCallback((
    block: LightElement | IndexedElement,
    point: { x: number; y: number },
  ) => {
    cardPointMenuRef.current?.open(block, point);
  }, []);

  const applyGridSnapshot = useCallback((place: TabLocation, grid: GridSnapshot): boolean => {
    if (!projectionRevisionOwner.accept("grid", grid.generation)) {
      return false;
    }
    gridGenerationRef.current = grid.generation;
    const routeKey = routeKeyFor(place);
    // A full read never comes back older than a partial read already in the
    // list: partial reads wait for it, and one in flight when it began is
    // dropped (`createFeedPatchQueue`).
    routeSnapshotCacheRef.current.set(routeKey, grid);
    // Preserve object identity for blocks whose content did not change so a
    // no-op refresh does not invalidate the grid's downstream memos or remount
    // any cards.
    setBlocks((prev) => reconcileBlocks(prev, grid.elements, heldSlugsRef.current));
    setGridSnapshotIdentity({ routeKey, generation: grid.generation });
    setTotalBlocks(grid.total_elements);
    setHasMoreBlocks(grid.has_more);
    setLoadingMoreBlocks(false);
    return true;
  }, [projectionRevisionOwner, routeKeyFor]);

  const invalidateRouteSnapshots = useCallback(() => {
    routeSnapshotCacheRef.current.clear();
    warmRoutePageBufferRef.current.clear();
    lastRevalidatedRouteKeyRef.current = null;
  }, []);
  /// The lists kept for other places may hold changed cards as they were.
  /// The list on screen is not read anew, so its warmed page stays warmed:
  /// a partial read asks for no further page.
  const dropCachedRoutes = useCallback(() => {
    routeSnapshotCacheRef.current.clear();
  }, []);

  // The page's partial reads: the cards a command, news of the space, a
  // ready preview or a closed card menu named are read alone and put into
  // the list, instead of the feed being read again from its first card
  // (SPEC_FRONTEND.md, «Обновление ленты»). One queue for the page's life.
  const feedPatchQueueRef = useRef<FeedPatchQueue | null>(null);
  const hasMoreBlocksRef = useRef(hasMoreBlocks);
  hasMoreBlocksRef.current = hasMoreBlocks;
  // Set below, where the feed's full read is defined.
  const readFeedInFullRef = useRef<(reason: FeedReadReason) => Promise<unknown>>(() => Promise.resolve());
  const patchFeed = useCallback(async ({ cards, reason, superseded }: FeedPatchRequest): Promise<FeedPatchOutcome> => {
    const path = vaultPathRef.current;
    const place = currentLocationRef.current;
    const routeKey = placeKey(place);
    const shown = shownListRef.current;
    // The list on screen is not this place's: only its own read brings it.
    if (path === null || shown === null || shown.routeKey !== routeKey) return "full";
    const order = shown.order;
    const list = blocksRef.current;
    // More cards named than the list holds: a full read reads fewer rows.
    if (cards.length > list.length) return "full";
    const named = new Set(cards);
    const end = feedPatchEnd(list, named, hasMoreBlocksRef.current);
    // Every card of the list is named and the feed has more: where the list
    // ends cannot be told.
    if (end === undefined) return "full";
    const patch = await readFeedChanges(path, place, order, cards, end, reason);
    if (
      superseded()
      || patch.path !== path
      || vaultPathRef.current !== path
      || currentPlaceKeyRef.current !== routeKey
      || shownListRef.current?.order !== order
    ) {
      // The answer is another space's, place's or order's, or a full read
      // that began meanwhile holds these cards.
      return "applied";
    }
    if (blocksRef.current !== list) {
      // The list changed while the answer was on its way (a page came): the
      // answer was read for the list as it was. The cards are read again.
      feedPatchQueueRef.current?.note(cards, reason);
      return "applied";
    }
    if (patch.range_lost) return "full";
    const patched = applyFeedPatch(list, named, patch.rows);
    if (patched === null || !projectionRevisionOwner.accept("grid", patch.generation)) return "full";
    gridGenerationRef.current = patch.generation;
    dropCachedRoutes();
    // Unchanged cards keep their objects, and a card whose menu is open
    // stays where it is, as after a full read.
    setBlocks((current) => (
      current === list ? reconcileBlocks(current, patched, heldSlugsRef.current) : current
    ));
    setGridSnapshotIdentity({ routeKey, generation: patch.generation });
    setTotalBlocks(patch.total_elements);
    setHasMoreBlocks(patch.has_more);
    if (feedPatchAnnounces(reason)) window.dispatchEvent(new Event("vault-refreshed"));
    return "applied";
  }, [dropCachedRoutes, projectionRevisionOwner]);
  const patchFeedRef = useRef(patchFeed);
  patchFeedRef.current = patchFeed;
  useEffect(() => {
    const queue = createFeedPatchQueue({
      patch: (request) => patchFeedRef.current(request),
      readInFull: (reason) => readFeedInFullRef.current(reason),
      onError: (error) => console.error("Failed to read the changed cards:", error),
    });
    feedPatchQueueRef.current = queue;
    return () => {
      queue.dispose();
      feedPatchQueueRef.current = null;
    };
  }, []);
  // Another place, order or space: what waited belonged to the list that is
  // going, and the new list is read in full.
  useEffect(() => {
    feedPatchQueueRef.current?.reset();
  }, [vaultPath, currentPlaceKey]);

  // A preview that lands before the feed holds its card: the feed read that
  // brings the card may have started before the preview was written, and
  // would leave the card on its provisional shape until the next full read.
  // Remembered briefly, re-read on arrival.
  const unseenPreviewSlugsRef = useRef(new Map<string, number>());
  useEffect(() => {
    unseenPreviewSlugsRef.current.clear();
  }, [vaultPath]);

  // A card whose preview landed before it did gets its row read again.
  useEffect(() => {
    const unseen = unseenPreviewSlugsRef.current;
    if (unseen.size === 0) return;
    const now = Date.now();
    for (const block of blocks) {
      const landedAt = unseen.get(block.slug);
      if (landedAt === undefined) continue;
      unseen.delete(block.slug);
      if (now - landedAt <= UNSEEN_PREVIEW_WINDOW_MS) feedPatchQueueRef.current?.note([block.id], "preview");
    }
  }, [blocks]);

  // Bump the feed cache-buster for a slug that is currently in the loaded feed.
  // Slugs outside the feed are ignored — their card is not mounted, so there is
  // nothing to refetch. This re-renders only the affected card (Grid keys the
  // version per GridItem), not the whole feed.
  const bumpFeedThumbVersion = useCallback((slug: string) => {
    if (!blocksRef.current.some((block) => block.slug === slug)) return;
    setFeedThumbVersions((prev) => {
      const next = new Map(prev);
      next.set(slug, (prev.get(slug) ?? 0) + 1);
      return next;
    });
  }, []);

  // The collection this tab is moving to because another tab renamed it.
  const followedCollectionRef = useRef<string | null>(null);
  // Redirect if navigated to a collection that doesn't exist: one without a
  // page in `channels`, whatever cards link its name (a collection exists
  // only as its page, SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1). Judged once
  // collections were read at least once, even when the space has none: a
  // restored tab, another tab's deletion or a page deleted outside Mine can
  // leave this tab in a collection that is gone (SPEC_TABS.md, В18).
  useEffect(() => {
    if (suppressRedirectRef.current) return;
    // Following a renamed collection: the new route lands after the renamed
    // list, and the old name in between is not a deletion (В18).
    const followed = followedCollectionRef.current;
    if (followed !== null) {
      if (currentTag !== followed) return;
      followedCollectionRef.current = null;
    }
    if (currentTag && taxonomyLoaded && !channels.some((c) => c.tag === currentTag)) {
      navigate("/");
    }
  }, [currentTag, channels, navigate, taxonomyLoaded]);

  const activeBlocks = blocks;
  const gridRouteSnapshotReady =
    gridSnapshotIdentity?.routeKey === routeKeyFor(currentLocation);
  const renderedDetailBlock = selectedBlock ?? closingDetailBlock;
  // The open element's related lists as the bottom bar shows them
  // (SPEC_KEYBOARD.md, СК9): where they stand and where the keyboard is.
  const [relatedKeys, setRelatedKeys] = useState<RelatedKeys | null>(null);
  // The menu the bar's Command entry opens, and so the chord it shows: over an
  // open element its own command, in the feed the selection's or the card's.
  const barMenuCommand = commandById(
    renderedDetailBlock ? "element-menu-open" : hasSelection ? "batch-menu" : "element-menu",
  );
  const renderedLinkedBlockSlug = selectedBlock?.slug
    ?? (detailChromeClosing ? closingDetailBlock?.slug ?? null : null);
  const renderedLinkedTags = selectedBlock
    ? selectedBlockTags
    : (detailChromeClosing ? closingDetailTags : []);
  const topChromeSurfaceClass = "bg-chrome";
  const topChromeSurfaceToken: NativeWindowChromeSurfaceToken = "--chrome";
  // The search overlay is modal: while it is open the feed answers no key,
  // ⌘K included (SPEC_SEARCH_OVERLAY.md; SPEC_AUDIT_FIXES.md, Г4.2).
  const gridKeyboardNavigationDisabled = Boolean(renderedDetailBlock)
    || renamingBlock !== null
    || deleteTargetSlug !== null
    || isCreatingChannel
    || searchOverlayOpen;
  useNativeWindowChromeSurface(topChromeSurfaceToken);

  useEffect(() => {
    window.localStorage.setItem(
      BOTTOM_ACTION_BAR_HIDDEN_STORAGE_KEY,
      bottomActionBarHidden ? "true" : "false",
    );
  }, [bottomActionBarHidden]);

  useEffect(() => {
    if (!renderedDetailBlock || detailChromeClosing) {
      setDetailChromeEntered(false);
      return;
    }
    setDetailChromeEntered(false);
    const frame = window.requestAnimationFrame(() => {
      setDetailChromeEntered(true);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [detailChromeClosing, renderedDetailBlock]);

  // The key's mark leaves the top rows a frame after they stood in their new
  // state: they changed with it on, and nothing moves as it goes (В1).
  useEffect(() => {
    if (!topRowsByKey) return;
    let second: number | null = null;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => setTopRowsByKey(false));
    });
    return () => {
      window.cancelAnimationFrame(first);
      if (second !== null) window.cancelAnimationFrame(second);
    };
  }, [detailChromeEntered, renderedDetailBlock, topRowsByKey]);

  useEffect(() => {
    setImagePreview(null);
  }, [selectedBlock?.slug]);

  const handleColumnCountChange = useCallback((n: number) => {
    gridColumnCountRef.current = n;
  }, []);

  // A route change made to follow a renamed collection keeps the open card
  // (SPEC_TABS.md, В18).
  const keepDetailOnRouteChangeRef = useRef(false);
  // The place the card's window stood over: the first run of the route's
  // effect below changes no place.
  const peekWindowPlaceRef = useRef(location.pathname);
  // Close Detail when navigating to a different route. Feed keyboard focus is
  // owned by Grid and resets with the route-scoped Grid instance.
  useEffect(() => {
    const placeChanged = peekWindowPlaceRef.current !== location.pathname;
    peekWindowPlaceRef.current = location.pathname;
    if (keepDetailOnRouteChangeRef.current) {
      keepDetailOnRouteChangeRef.current = false;
      return;
    }
    cancelPendingDetailClose();
    // In another place the card's window lands nowhere: it fades down over
    // the new feed, which stands under it by now (SPEC_ELEMENT_PEEK.md, О5, О11;
    // user's decision of 05.11.2026). A window already closing goes the same
    // way from where it stands.
    if (placeChanged) setPeekExit("switch");
    setSelectedBlock(null);
    setSelectedBlockAnchor(null);
    setGridFocusRestore(null);
  }, [location.pathname, cancelPendingDetailClose]);

  // The half of the top row over the feed takes a second row when the row
  // cannot hold it (SPEC_NARROW_WINDOW.md, У10).
  const topRowWrap = useTopRowWrap();

  // ── Sidebar over the feed ──────────────────────────────────────────────
  // A window too narrow for the sidebar beside the feed lays it over the
  // feed (SPEC_NARROW_WINDOW.md, У1, У4 по У8). The sidebar beside the feed
  // answers the two callbacks: it is shown when the window widens with the
  // sidebar open over the feed (У7), and takes an intent that reached the
  // page after the window widened.
  const besideSidebarRef = useRef<{ collapsed: boolean; toggle: (byKey?: boolean) => void } | null>(null);
  // The sidebar was opened for the keyboard (SPEC_KEYBOARD.md, М8). Declared here
  // because the sidebar's own hooks read it; the keyboard's focus owner below,
  // `useSidebarKeyboardFocus`, sets it. Never stored.
  const [sidebarOpenedForKeyboard, setSidebarOpenedForKeyboard] = useState(false);
  const sidebarOverlay = useSidebarOverlay({
    tab: tabPage,
    openedForKeyboard: sidebarOpenedForKeyboard,
    onWidenWhileOpen: () => {
      const beside = besideSidebarRef.current;
      if (beside?.collapsed) beside.toggle();
    },
    onBesideIntent: (intent, byKey) => {
      const beside = besideSidebarRef.current;
      if (!beside) return;
      if (intent.kind === "toggle" || beside.collapsed === intent.open) beside.toggle(byKey);
    },
    takeKeyCommand: takeSidebarKeyCommand,
    // Over the image preview the picture goes first (15.11.2026).
    commandGate: (byKey, run) => runPastImagePreview(byKey ? "key" : "pointer", run),
  });
  const sidebarNarrow = sidebarOverlay.narrow;
  const closeSidebarOverlay = sidebarOverlay.close;
  bottomBarScrollsRef.current = sidebarNarrow;
  const sidebarOverlayOpenRef = useRef(sidebarOverlay.open);
  sidebarOverlayOpenRef.current = sidebarOverlay.open;
  // `Rename…` of a card's menu (SPEC_FRONTEND.md, «RenameBlockDialog»; user's
  // decision of 05.11.2026): the open card's name takes it, in the header that
  // holds it, the top row or the card's window. The dialog serves where that
  // field is not there or cannot take the focus: everything under the sidebar
  // over the feed is inert. Stable, so a card opening re-renders no feed card.
  const topRowNameFieldRef = useRef<ChromeNameFieldHandle>(null);
  const peekNameFieldRef = useRef<ChromeNameFieldHandle>(null);
  const handleRequestRename = useCallback((block: LightElement | IndexedElement) => {
    const nameField = () => {
      if (selectedBlockRef.current?.slug !== block.slug || sidebarOverlayOpenRef.current) return null;
      return (detailViewRef.current === "peek" ? peekNameFieldRef : topRowNameFieldRef).current;
    };
    if (nameField()) afterMenuCloses(() => nameField()?.startEditing());
    else setRenamingBlock(block);
  }, []);
  // Into a narrow window or out of it: the bar shows everything in its
  // scrolling row, or hides entries by priority again (У13).
  useLayoutEffect(() => {
    remeasureBottomBar();
  }, [remeasureBottomBar, sidebarNarrow]);

  // ── Sidebar resize ──────────────────────────────────────────────────────
  // A layout the backend sends while the image preview is open waits for the
  // picture: by the View menu or ⌃⌘S the picture goes in this frame, by the
  // tab bar's button it fades out first, and only then does the sidebar move
  // (user's decision of 15.11.2026).
  const shownWindowSidebar = useHeldPastImagePreview(
    windowSidebar,
    imagePreviewOpen,
    windowSidebarChangedByKey,
    runPastImagePreview,
  );
  const {
    width: sidebarWidth,
    collapsed: sidebarCollapsed,
    isResizing: sidebarResizing,
    widthAnimating: sidebarWidthAnimating,
    widthTransition: sidebarWidthTransition,
    widthPhase: sidebarWidthPhase,
    openWidth: sidebarOpenWidth,
    besideShown: sidebarBesideShown,
    besideOpenShown: sidebarBesideOpenShown,
    startResize,
    updateResize,
    endResize,
    resizeTo: resizeSidebarTo,
    toggleCollapsed,
  } = useSidebarResize(shownWindowSidebar, sidebarNarrow, sidebarOpenedForKeyboard, windowSidebarChangedByKey);
  // The toggle during the keyboard's visit, from the bottom bar or forwarded by the
  // backend (`onBesideIntent` above): the sidebar on screen goes, and what is stored
  // already says hidden, so nothing is written.
  const toggleBesideSidebar = sidebarOpenedForKeyboard
    ? () => setSidebarOpenedForKeyboard(false)
    : toggleCollapsed;
  besideSidebarRef.current = { collapsed: sidebarCollapsed, toggle: toggleBesideSidebar };
  // What is stored changed under the visit: a drag of the edge stored it open. That
  // is the person's now, and nothing hides the sidebar after the visit.
  const windowSidebarCollapsed = shownWindowSidebar?.collapsed;
  useEffect(() => {
    setSidebarOpenedForKeyboard(false);
  }, [windowSidebarCollapsed]);
  // The sidebar beside the feed and its filter row in the top row are on the
  // page while the window holds them, and for the motion of their leaving
  // when it narrows past the threshold (SPEC_NARROW_WINDOW.md, У7). One
  // sidebar is mounted at a time: the one over the feed takes over at once.
  const sidebarBesideMounted = sidebarBesideShown && !sidebarOverlay.open;
  // The sidebar is on screen: beside the feed unless collapsed, over the
  // feed when open.
  const sidebarShown = sidebarNarrow ? sidebarOverlay.open : !sidebarCollapsed;
  // The top row names one place (DESIGN_SYSTEM.md, «Одно название в ряду»;
  // user's decision of 11.11.2026). Full page, an open card's name takes the
  // place's room wherever the sidebar stands, through the name's exit
  // (SPEC_NARROW_WINDOW.md, У15). The card's window leaves its name out of
  // the row (SPEC_ELEMENT_PEEK.md, О5), and the place's name with it while the
  // sidebar is hidden: gone as the window opens, back as it begins to close.
  const topRowDetailBlock = topRowCard(renderedDetailBlock, seenCardView);
  const topRowCardView: TopRowCardView = topRowDetailBlock !== null
    ? "full"
    : selectedBlock !== null && seenCardView === "peek" ? "window" : "none";
  const placeReplaced = !topRowShowsPlace({
    sidebar: !sidebarNarrow && !sidebarCollapsed ? "beside" : "hidden",
    card: topRowCardView,
  });
  // The bottom bar's button and ⌃⌘S outside the app shell act on the
  // sidebar where it stands; in the app the backend routes them (У4).
  // `byKey`: ⌃⌘S heard by the page, which moves the sidebar at once
  // (SPEC_MOTION_LEVELS.md, УД4); the bottom bar's button moves it by the level.
  const toggleSidebar: (byKey?: boolean) => void = sidebarNarrow ? sidebarOverlay.toggle : toggleBesideSidebar;

  // The filter row over the sidebar's table narrows the space name so the
  // field keeps its minimum (useSidebarRowFit.ts).
  const { fit: sidebarRowFit, rowRef: sidebarRowRef } = useSidebarRowFit(
    sidebarSearchInputRef,
    [
      vaultPath,
      sidebarCollapsed,
      sidebarNarrow,
      sidebarShown,
      renderedDetailBlock !== null,
      sidebarSearchHasValue,
      isSyncing,
      blocks.some((item) => item.content_in_cloud),
    ].join("|"),
  );



  // ── dnd-kit sensors ────────────────────────────────────────────────────
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
  );

  // ── Channel preview cards (sidebar thumbnails) ─────────────────────────
  //
  // Derived state: the hook owns only the current snapshot + cache-buster
  // versions. All invalidation scheduling now lives in App.tsx so grid,
  // taxonomy and previews share one coalesced refresh loop.

  const { channelPreviews, refresh: loadPreviews, bumpThumbVersion } = useChannelPreviewsEvents({
    thumbsRootPath: vaultReady ? thumbsRootPath : null,
    revisionOwner: projectionRevisionOwner,
  });

  // Phase 2 thumbnail upgrade pipeline: Web Worker decodes webp/heic/
  // video media via the browser's native decoder and writes real JPEG
  // bytes back through save_thumb. Mounts once vault is open, and only in
  // the tab that leads the space: one page decodes for all of them, and a
  // hidden page has no frames to decode with (SPEC_TABS.md, В19).
  useThumbnailUpgrade(vaultReady && lead);

  // Errors are kept per source, and only that source clears its own
  // (SPEC_AUDIT_FIXES.md, Г4.1, Д2.4): a late collections answer never hides
  // a failed feed read, and no successful read hides a failed index pass.
  // - Opening the space: cleared by opening a space again.
  // - The index pass: cleared by a pass that finishes without one, or a new
  //   open. A read that succeeds reads the index as it is, not a repaired one.
  // - The feed read (its route or its next page) and the collections read:
  //   cleared by their own next successful answer.
  // - Creating an element from a selection: cleared by closing its notice or
  //   by a new open.
  const [openError, setOpenError] = useState<string | null>(null);
  const [indexingError, setIndexingError] = useState<string | null>(null);
  const [gridLoadError, setGridLoadError] = useState<string | null>(null);
  const [taxonomyLoadError, setTaxonomyLoadError] = useState<string | null>(null);
  const [selectionCardError, setSelectionCardError] = useState<string | null>(null);
  const loadError = openError ?? indexingError ?? gridLoadError ?? taxonomyLoadError;
  const indexingNotice = useErrorNotice(indexingError);
  const gridLoadNotice = useErrorNotice(gridLoadError);
  const taxonomyLoadNotice = useErrorNotice(taxonomyLoadError);
  // Failures of actions whose menu or window had closed: this tab's own,
  // lead or not (SPEC_DEEP_AUDIT.md, Н11).
  const actionFailures = useActionFailures();

  useEffect(() => {
    if (!loadError) return;
    // An error in the feed's place is this tab's first screen too (В5).
    onFirstScreenRef.current?.();
    if (!isTauri()) return;
    return scheduleAfterNextPaint(() => {
      void recordStartupMilestone("interactive").catch(() => {});
      void startStartupMaintenance().catch((error) => {
        console.warn("Startup maintenance could not begin:", error);
      });
    });
  }, [loadError]);

  const cancelGridRetry = useCallback(() => {
    if (gridRetryTimerRef.current !== null) {
      window.clearTimeout(gridRetryTimerRef.current);
      gridRetryTimerRef.current = null;
    }
  }, []);

  const cancelPageRetry = useCallback(() => {
    if (pageRetryTimerRef.current !== null) {
      window.clearTimeout(pageRetryTimerRef.current);
      pageRetryTimerRef.current = null;
    }
  }, []);

  // A failed route read is read again on its own, a bounded number of times.
  // The retry re-reads the whole loaded range of the route that failed; any
  // newer read cancels it, and a route or space change leaves it unanswered.
  const scheduleGridRetry = useCallback((place: TabLocation) => {
    cancelGridRetry();
    const attempt = gridRetryAttemptsRef.current;
    const delay = FEED_READ_RETRY_DELAYS_MS[attempt];
    if (delay === undefined) return;
    gridRetryAttemptsRef.current = attempt + 1;
    const pathAtStart = vaultPathRef.current;
    gridRetryTimerRef.current = window.setTimeout(() => {
      gridRetryTimerRef.current = null;
      if (vaultPathRef.current !== pathAtStart || currentPlaceKeyRef.current !== placeKey(place)) return;
      void loadGridSnapshotRef.current({ place, preserveLoadedRange: true, retry: true });
    }, delay);
  }, [cancelGridRetry]);

  const invalidateRoutesForTags = useCallback((affectedTags: readonly string[]) => {
    // Everything and every author's feed hold these cards too.
    const routeKeys = [
      routeKeyFor({ kind: "everything" }),
      ...[...routeSnapshotCacheRef.current.keys()].filter(isAuthorPlaceKey),
      ...affectedTags.map((tag) => routeKeyFor({ kind: "collection", tag })),
    ];
    for (const routeKey of routeKeys) {
      routeSnapshotCacheRef.current.delete(routeKey);
      warmRoutePageBufferRef.current.delete(routeKey);
    }
    lastRevalidatedRouteKeyRef.current = null;
  }, [routeKeyFor]);

  const loadGridSnapshot = useCallback(async ({
    place = currentLocationRef.current,
    preferCachedRoute = false,
    invalidateCachedRoutes = false,
    preserveLoadedRange = false,
    retry = false,
    reason = "route",
  }: {
    place?: TabLocation;
    preferCachedRoute?: boolean;
    invalidateCachedRoutes?: boolean;
    /**
     * When refreshing the currently displayed route, re-fetch the whole loaded
     * range (all pages the user has scrolled through) instead of just the
     * first page. Without this a refresh after a vault change would truncate a
     * deep feed back to one page, collapsing the viewport and jumping the
     * scroll position.
     */
    preserveLoadedRange?: boolean;
    /** The read is an automatic retry of a failed one and spends its budget. */
    retry?: boolean;
    /** Why the feed is read, for the read's line in `Mine.log`. */
    reason?: FeedReadReason;
  } = {}) => {
    const requestId = ++loadRequestIdRef.current;
    cancelGridRetry();
    // The route's list is read again from its first card: a page retry for
    // the list on screen has nothing left to continue.
    cancelPageRetry();
    if (!retry) gridRetryAttemptsRef.current = 0;
    paginationRequestRef.current = null;
    setLoadingMoreBlocks(false);
    const pathAtStart = vaultPathRef.current;
    const placeAtStart = place;
    const routeKey = routeKeyFor(placeAtStart);
    const orderAtStart = getFeedDisplay().sort;
    const started = performance.now();
    if (invalidateCachedRoutes) {
      invalidateRouteSnapshots();
    }
    if (preferCachedRoute) {
      const cached = routeSnapshotCacheRef.current.get(routeKey);
      // Cached routes are dropped whenever the order changes, so a cached list
      // is a list in the current order.
      if (cached && applyGridSnapshot(placeAtStart, cached)) {
        shownListRef.current = { routeKey, order: orderAtStart };
        setGridLoadError(null);
      }
    }
    console.info("[startup] loadGrid:start", {
      requestId,
      place: routeKey,
      preferCachedRoute,
    });
    // The refresh path always targets the current route, so the loaded block
    // count is that route's loaded range. Round up to a whole number of pages
    // (minimum one) so the backend returns the full contiguous span.
    const loadedCount = preserveLoadedRange ? blocksRef.current.length : 0;
    const pageLimit = refreshPageLimit(loadedCount, GRID_PAGE_SIZE);
    // This read holds every card named until now; the cards named while it
    // is out are read after it (SPEC_FRONTEND.md, «Обновление ленты»).
    feedPatchQueueRef.current?.fullReadStarted();
    try {
      const grid = await fetchGridBlocks(placeAtStart, null, pageLimit, orderAtStart, retry ? "retry" : reason);
      if (
        loadRequestIdRef.current !== requestId
        || vaultPathRef.current !== pathAtStart
        || currentPlaceKeyRef.current !== routeKey
      ) {
        return false;
      }
      if (!applyGridSnapshot(placeAtStart, grid)) {
        return false;
      }
      shownListRef.current = { routeKey, order: orderAtStart };
      gridRetryAttemptsRef.current = 0;
      pageRetryAttemptsRef.current = 0;
      setAppliedRouteLoadId(requestId);
      setIndexRereadAfterLoadId((after) => (after !== null && requestId > after ? null : after));
      setGridLoadError(null);
      window.dispatchEvent(new Event("vault-refreshed"));
      console.info("[startup] loadGrid:done", {
        requestId,
        blocks: grid.elements.length,
        elapsedMs: Math.round(performance.now() - started),
      });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        loadRequestIdRef.current === requestId
        && vaultPathRef.current === pathAtStart
        && currentPlaceKeyRef.current === routeKey
      ) {
        console.error("[LOAD_GRID] FAILED:", msg, err);
        // The list on screen stays. Paging waits for the retry: the next page
        // continues the list only once it is read again (Д1.4).
        setGridLoadError(msg);
        scheduleGridRetry(placeAtStart);
      }
      console.error("[startup] loadGrid:failed", {
        requestId,
        place: routeKey,
        elapsedMs: Math.round(performance.now() - started),
        error: msg,
      });
      return false;
    } finally {
      feedPatchQueueRef.current?.fullReadSettled();
    }
  }, [applyGridSnapshot, cancelGridRetry, cancelPageRetry, invalidateRouteSnapshots, routeKeyFor, scheduleGridRetry]);

  const loadTaxonomySnapshotState = useCallback(async () => {
    const requestId = ++taxonomyRequestIdRef.current;
    const pathAtStart = vaultPathRef.current;
    const started = performance.now();
    console.info("[startup] loadTaxonomy:start", { requestId });
    try {
      const snapshot = await listTaxonomySnapshot();
      if (
        taxonomyRequestIdRef.current !== requestId
        || vaultPathRef.current !== pathAtStart
      ) {
        return;
      }
      if (!projectionRevisionOwner.accept("taxonomy", snapshot.generation)) {
        return;
      }
      setTags(snapshot.tags);
      setChannels(snapshot.channels);
      setTaxonomyLoaded(true);
      setTotalBlocks(snapshot.total_elements);
      // Kept outside React state: hovering cards and rows reads it on every
      // pointer move (SPEC_ELEMENT_STATES.md, С3 and С4).
      setCollectionMemberships(snapshot.memberships ?? []);
      setTaxonomyLoadError(null);
      console.info("[startup] loadTaxonomy:done", {
        requestId,
        tags: snapshot.tags.length,
        channels: snapshot.channels.length,
        elapsedMs: Math.round(performance.now() - started),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        taxonomyRequestIdRef.current === requestId
        && vaultPathRef.current === pathAtStart
      ) {
        console.error("[LOAD_TAXONOMY] FAILED:", msg, err);
        setTaxonomyLoadError(msg);
      }
      console.error("[startup] loadTaxonomy:failed", {
        requestId,
        elapsedMs: Math.round(performance.now() - started),
        error: msg,
      });
    }
  }, [projectionRevisionOwner]);

  const acceptGraphRevision = useCallback(
    (revision: ProjectionRevision) => projectionRevisionOwner.accept("graph", revision),
    [projectionRevisionOwner],
  );

  const loadGridSnapshotRef = useRef(loadGridSnapshot);
  loadGridSnapshotRef.current = loadGridSnapshot;

  // A new order re-reads the feed from its first card. The load bumps the
  // request id, so a page of the old order still in flight is dropped, and
  // cached routes of the old order are discarded (SPEC_FEED_DISPLAY.md, Д8).
  const { sort: feedSort } = useFeedDisplay();
  const appliedFeedSortRef = useRef(feedSort);
  useEffect(() => {
    if (appliedFeedSortRef.current === feedSort) return;
    appliedFeedSortRef.current = feedSort;
    if (!vaultReady) return;
    invalidateRouteSnapshots();
    setScrollToTopSignal((n) => n + 1);
    void loadGridSnapshotRef.current({ invalidateCachedRoutes: true });
  }, [feedSort, invalidateRouteSnapshots, vaultReady]);
  const loadTaxonomySnapshotRef = useRef(loadTaxonomySnapshotState);
  loadTaxonomySnapshotRef.current = loadTaxonomySnapshotState;
  const initialRouteLoadDoneRef = useRef(false);

  useEffect(() => {
    if (!selectedBlock) {
      setSelectedBlockTags([]);
      return;
    }

    if ("tags" in selectedBlock) {
      setSelectedBlockTags(selectedBlock.tags);
      return;
    }

    let cancelled = false;
    setSelectedBlockTags([]);
    void getBlock(selectedBlock.slug)
      .then((full) => {
        if (!cancelled && full) {
          setSelectedBlockTags(full.tags);
        }
      })
      .catch((error) => {
        console.error("Failed to load block tags:", error);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedBlock]);

  // The delete window opens once its plan is here (user's decision of
  // 11.10.2026): the plan comes from the index at once, and the window shows
  // at its final width instead of widening when the media arrive. A closed
  // window keeps its plan, so it leaves at the width it had.
  useEffect(() => {
    if (!deleteTargetSlug) return;

    let cancelled = false;
    prepareDeleteBlock(deleteTargetSlug)
      .then((plan) => {
        if (!cancelled) setDeletePlan(plan);
      })
      .catch((err) => {
        if (!cancelled) {
          setDeletePlanError(err instanceof Error ? err.message : String(err));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [deleteTargetSlug]);

  const flushRefreshQueue = useCallback(async () => {
    if (!vaultReady || refreshInFlightRef.current) {
      return;
    }
    const pending = pendingRefreshRef.current;
    if (!pending.grid && !pending.taxonomy && !pending.previews) {
      return;
    }
    pendingRefreshRef.current = {
      grid: false,
      taxonomy: false,
      previews: false,
    };
    refreshInFlightRef.current = true;
    refreshStartedAtRef.current = performance.now();
    try {
      await Promise.all([
        pending.grid
          ? loadGridSnapshotRef.current({ preferCachedRoute: true, preserveLoadedRange: true, reason: "news" })
          : Promise.resolve(),
        pending.taxonomy ? loadTaxonomySnapshotRef.current() : Promise.resolve(),
        pending.previews ? loadPreviews() : Promise.resolve(),
      ]);
    } finally {
      refreshInFlightRef.current = false;
      const next = pendingRefreshRef.current;
      if ((next.grid || next.taxonomy || next.previews) && refreshTimerRef.current === null) {
        // What came while this read was out: one more read, a debounce after
        // this one began.
        const delayMs = Math.max(0, REFRESH_BURST_DEBOUNCE_MS - (performance.now() - (refreshStartedAtRef.current ?? 0)));
        refreshDueAtRef.current = performance.now() + delayMs;
        refreshTimerRef.current = window.setTimeout(() => {
          refreshTimerRef.current = null;
          refreshDueAtRef.current = null;
          void flushRefreshQueue();
        }, delayMs);
      }
    }
  }, [loadPreviews, vaultReady]);

  const scheduleRefresh = useCallback((
    flags: {
      grid?: boolean;
      taxonomy?: boolean;
      previews?: boolean;
    },
    delayMs = REFRESH_BURST_DEBOUNCE_MS,
    options: { force?: boolean } = {},
  ) => {
    if (!vaultReady) {
      return;
    }
    if (flags.grid) pendingRefreshRef.current.grid = true;
    if (flags.taxonomy) pendingRefreshRef.current.taxonomy = true;
    if (flags.previews) pendingRefreshRef.current.previews = true;
    if (options.force && refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
      refreshDueAtRef.current = null;
    }
    if (refreshInFlightRef.current || refreshTimerRef.current !== null) {
      return;
    }
    refreshDueAtRef.current = performance.now() + delayMs;
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      refreshDueAtRef.current = null;
      void flushRefreshQueue();
    }, delayMs);
  }, [flushRefreshQueue, vaultReady]);

  /// News that the space changed (`vault-changed`: another tab's command, the
  /// watcher, a sync pass) reaches the feed, the collections and the sidebar
  /// here, and only here. The first news after a quiet spell is read at once;
  /// news that keeps coming (the watcher sends it every 300 ms through a long
  /// sync) is read once per `REFRESH_BURST_DEBOUNCE_MS`. Before 10.11.2026
  /// every news waited the whole debounce, and a tab hidden meanwhile never
  /// read it: a hidden page's timers wait (SPEC_TABS.md, В15, В19).
  const followSpaceNews = useCallback((feedInFull: boolean) => {
    const now = performance.now();
    const startedAt = refreshStartedAtRef.current;
    const readAt = startedAt === null ? now : Math.max(now, startedAt + REFRESH_BURST_DEBOUNCE_MS);
    const dueAt = refreshDueAtRef.current;
    scheduleRefresh(
      { grid: feedInFull, taxonomy: true, previews: true },
      readAt - now,
      // A read already due sooner stays; one due later (the per-file news
      // of the same change set it) is brought forward.
      { force: dueAt === null || readAt < dueAt },
    );
  }, [scheduleRefresh]);

  /// Shown again: what the tab heard while hidden is read now, the committed
  /// index and not the disk (SPEC_TABS.md, В42).
  const readWhatWasHeardWhileHidden = useCallback(() => {
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
      refreshDueAtRef.current = null;
    }
    void flushRefreshQueue();
    // The cards named while hidden waited on a timer too.
    feedPatchQueueRef.current?.flush();
  }, [flushRefreshQueue]);

  const handleCardMenuOpenChange = useCallback((slug: string, open: boolean) => {
    let wasHeld = false;
    setHeldSlugs((current) => {
      if (open) {
        if (current.has(slug)) return current;
        return new Set(current).add(slug);
      }
      wasHeld = current.has(slug);
      if (!wasHeld) return current;
      const next = new Set(current);
      next.delete(slug);
      return next;
    });
    if (open || !wasHeld) return;
    // The menu is gone, so the feed can finally close over the card. Its row
    // is read rather than filtered locally: the index is the only thing that
    // knows whether the card still belongs here. One card, not the feed:
    // until 15.11.2026 every closed card menu read the whole loaded feed
    // again (SPEC_FRONTEND.md, «Обновление ленты»).
    const released = blocksRef.current.find((block) => block.slug === slug);
    if (released) feedPatchQueueRef.current?.note([released.id], "element_menu");
  }, []);

  /// The feed after this page's own commands: the cards they named are read
  /// alone. Read in full when no command answered since the last refresh
  /// (the refresh has another cause), or when a command could not name its
  /// cards or failed (SPEC_FRONTEND.md, «Обновление ленты»).
  const readFeedAfterOwnChange = useCallback(async () => {
    const own = takeOwnFeedChanges();
    if (own === null || own.unknown) {
      await loadGridSnapshot({ invalidateCachedRoutes: true, preserveLoadedRange: true, reason: "own_command" });
      return;
    }
    if (own.cards.length === 0) {
      // The command changed no card's row (a media file no card shows), but
      // it changed the space: what reads the space reads it again.
      window.dispatchEvent(new Event("vault-refreshed"));
      return;
    }
    const queue = feedPatchQueueRef.current;
    if (!queue) return;
    queue.note(own.cards, "own_command");
    await queue.settled();
  }, [loadGridSnapshot]);
  /// The feed in full, whatever this page's commands named: for a change
  /// that names no cards.
  const readFeedInFull = useCallback(async (reason: FeedReadReason) => {
    takeOwnFeedChanges();
    await loadGridSnapshot({ invalidateCachedRoutes: true, preserveLoadedRange: true, reason });
  }, [loadGridSnapshot]);
  readFeedInFullRef.current = (reason) => (
    loadGridSnapshot({ invalidateCachedRoutes: true, preserveLoadedRange: true, reason })
  );

  /// The page after its own command: the feed by the cards the command named,
  /// the collections and the sidebar previews in full. `feedInFull`: the
  /// change names no cards (the first index of a space), and the feed is
  /// read in full for `feedInFull`.
  const reloadAllSnapshots = useCallback(async (feedInFull?: FeedReadReason) => {
    // A full read of the feed drops everything kept for the routes itself.
    dropCachedRoutes();
    await Promise.all([
      // The list keeps whatever the user had scrolled through: the named
      // cards change in place, and a full read reads the whole loaded range.
      // A read of the first page alone would unmount every card past it:
      // video restarts, posters refetch, and the feed visibly rebuilds around
      // an edit that touched one card.
      feedInFull === undefined ? readFeedAfterOwnChange() : readFeedInFull(feedInFull),
      loadTaxonomySnapshotState(),
      loadPreviews(),
    ]);
  }, [dropCachedRoutes, loadPreviews, loadTaxonomySnapshotState, readFeedAfterOwnChange, readFeedInFull]);

  // A failed next page is asked again on its own, a bounded number of times,
  // while the route load it continues is still the one on screen. Any route
  // read cancels it: that read brings the list again from its first card.
  const schedulePageRetry = useCallback(() => {
    cancelPageRetry();
    const attempt = pageRetryAttemptsRef.current;
    const delay = FEED_READ_RETRY_DELAYS_MS[attempt];
    if (delay === undefined) return;
    pageRetryAttemptsRef.current = attempt + 1;
    const pathAtStart = vaultPathRef.current;
    const placeKeyAtStart = currentPlaceKeyRef.current;
    const routeLoadRequestIdAtStart = loadRequestIdRef.current;
    pageRetryTimerRef.current = window.setTimeout(() => {
      pageRetryTimerRef.current = null;
      if (
        vaultPathRef.current !== pathAtStart
        || currentPlaceKeyRef.current !== placeKeyAtStart
        || loadRequestIdRef.current !== routeLoadRequestIdAtStart
      ) {
        return;
      }
      void loadNextPageRef.current({ retry: true });
    }, delay);
  }, [cancelPageRetry]);

  const loadNextPage = useCallback(async ({ retry }: { retry: boolean }) => {
    if (paginationRequestRef.current || !hasMoreBlocks) return;
    // A newer route load has not landed: the list on screen is not the one the
    // next page continues.
    if (appliedRouteLoadId !== loadRequestIdRef.current) return;
    // A failed read is answered by its own bounded retry, not by the feed. The
    // feed asks whenever it stands at its end and nothing is loading, so a
    // request it makes after a failure would fail again at once, and again,
    // as fast as the store answers (SPEC_AUDIT_FIXES.md, Д1.4).
    if (
      !retry
      && (gridLoadError !== null || gridRetryTimerRef.current !== null || pageRetryTimerRef.current !== null)
    ) {
      return;
    }
    const requestToken = {};
    paginationRequestRef.current = requestToken;
    const pathAtStart = vaultPathRef.current;
    const placeAtStart = currentLocationRef.current;
    const placeKeyAtStart = placeKey(placeAtStart);
    // The page comes after the last card of the list, by that card's place
    // in the feed's order and not by its number: cards added or removed
    // before it do not shift the page (SPEC_STORAGE.md, «Страница ленты по
    // ключу»).
    const lastAtStart = blocksRef.current[blocksRef.current.length - 1] ?? null;
    const routeLoadRequestIdAtStart = loadRequestIdRef.current;
    // The next page continues the list on screen, in that list's order.
    const orderAtStart = shownListRef.current?.order ?? getFeedDisplay().sort;
    // The page was read before a change the list already shows: asked again.
    let olderThanList = false;
    setLoadingMoreBlocks(true);
    try {
      const grid = await fetchGridBlocks(placeAtStart, lastAtStart, GRID_PAGE_SIZE, orderAtStart, "page");
      if (
        vaultPathRef.current !== pathAtStart
        || currentPlaceKeyRef.current !== placeKeyAtStart
        || loadRequestIdRef.current !== routeLoadRequestIdAtStart
      ) {
        return;
      }
      // A page newer than the list is taken: it is read by a place, so what
      // changed before that place moved nothing in it, and the change itself
      // reaches the list by its own news. A page older than the list may
      // hold cards as they were before a change the list already shows.
      const listGeneration = gridGenerationRef.current;
      if (listGeneration === null || grid.generation < listGeneration) {
        olderThanList = listGeneration !== null;
        return;
      }
      if (!projectionRevisionOwner.accept("grid", grid.generation)) return;
      gridGenerationRef.current = grid.generation;
      // The page's rows are read here, in the task the page arrived in; the
      // feed's change of list renders in a task of its own and finds them
      // read (SPEC_FEED_SCROLL_PERFORMANCE.md, «Проверка роста ленты»).
      prepareArrivingElements(grid.elements);
      setBlocks((prev) => {
        const seen = feedElementIds(prev);
        const appended = grid.elements.filter((block) => !seen.has(block.id));
        const nextBlocks = appended.length > 0 ? [...prev, ...appended] : prev;
        routeSnapshotCacheRef.current.set(placeKeyAtStart, {
          generation: grid.generation,
          elements: nextBlocks,
          total_elements: grid.total_elements,
          has_more: grid.has_more,
        });
        return nextBlocks;
      });
      setTotalBlocks(grid.total_elements);
      setHasMoreBlocks(grid.has_more);
      pageRetryAttemptsRef.current = 0;
      // Paging is refused while a feed read has failed, so the error a retried
      // page answers is that page's own.
      if (retry) setGridLoadError(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        vaultPathRef.current === pathAtStart
        && currentPlaceKeyRef.current === placeKeyAtStart
        && loadRequestIdRef.current === routeLoadRequestIdAtStart
      ) {
        console.error("[LOAD_MORE] FAILED:", msg, err);
        // The route's own retry, its timer and its budget, are not the page's
        // to restart or spend.
        setGridLoadError(msg);
        schedulePageRetry();
      }
    } finally {
      if (paginationRequestRef.current === requestToken) {
        paginationRequestRef.current = null;
      }
      if (
        vaultPathRef.current === pathAtStart
        && currentPlaceKeyRef.current === placeKeyAtStart
        && loadRequestIdRef.current === routeLoadRequestIdAtStart
      ) {
        setLoadingMoreBlocks(false);
      }
      // Read now, the page is not older than the list.
      if (olderThanList) void loadNextPageRef.current({ retry });
    }
  }, [appliedRouteLoadId, gridLoadError, hasMoreBlocks, projectionRevisionOwner, schedulePageRetry]);
  const loadNextPageRef = useRef(loadNextPage);
  loadNextPageRef.current = loadNextPage;

  // The feed's own request for the next page.
  const loadMoreBlocks = useCallback(() => loadNextPage({ retry: false }), [loadNextPage]);

  // Paint the first page immediately, then warm exactly one additional page
  // for the active route. Subsequent pages remain demand-driven by Grid's
  // adaptive runway, so startup stays fast without exposing page boundaries
  // during a native trackpad flick.
  useEffect(() => {
    if (
      !vaultReady
      || feedViewMode !== "grid"
      || !gridRouteSnapshotReady
      || blocks.length === 0
      || !hasMoreBlocks
      // A cached list is on screen while its fresh read is in flight: the warm
      // page waits for that read instead of being spent on a refused request.
      || appliedRouteLoadId !== loadRequestIdRef.current
      // A failed feed read refuses paging until its retry succeeds (Д1.4).
      || gridLoadError !== null
    ) {
      return;
    }
    const routeKey = currentPlaceKey;
    if (warmRoutePageBufferRef.current.has(routeKey)) return;
    warmRoutePageBufferRef.current.add(routeKey);
    void loadMoreBlocks();
  }, [
    appliedRouteLoadId,
    blocks.length,
    currentPlaceKey,
    feedViewMode,
    gridLoadError,
    gridRouteSnapshotReady,
    hasMoreBlocks,
    loadMoreBlocks,
    vaultReady,
  ]);

  // The empty-space onboarding shows where the extension is: the folder a
  // browser loads once (SPEC_ONBOARDING.md, О16).
  // Answers once Finder has shown it: the screen says so only then, and says
  // why it did not otherwise (SPEC_DEEP_AUDIT.md, Е6.6).
  const revealClipperExtensionFolder = useCallback(async () => {
    const folder = await clipperExtensionFolder();
    await revealItemInDir(folder);
  }, []);

  const checkSpaceOnboarding = useCallback(() => {
    const path = vaultPath;
    void spaceOnboardingPending()
      .then((owed) => {
        if (vaultPathRef.current === path) setSpaceOnboardingOwed(owed);
      })
      .catch(() => {});
  }, [vaultPath]);
  useEffect(() => {
    setSpaceOnboardingOwed(null);
    if (vaultReady) checkSpaceOnboarding();
  }, [checkSpaceOnboarding, vaultReady]);
  // Cards appeared while the onboarding was owed: the space's index is asked
  // again and records its first card, after which deleting every card leaves
  // an empty feed, not the introduction (О15).
  useEffect(() => {
    if (spaceOnboardingOwed === true && totalBlocks > 0) checkSpaceOnboarding();
  }, [checkSpaceOnboarding, spaceOnboardingOwed, totalBlocks]);

  useEffect(() => {
    let cancelled = false;
    setVaultReady(false);
    setOpenError(null);
    setIndexingError(null);
    setGridLoadError(null);
    setTaxonomyLoadError(null);
    setSelectionCardError(null);
    setDeleteKeptMedia(null);
    setDeleteCollectionKeptLinks(null);
    cancelGridRetry();
    cancelPageRetry();
    setThumbsRootPath(null);
    invalidateRouteSnapshots();
    pendingRefreshRef.current = {
      grid: false,
      taxonomy: false,
      previews: false,
    };
    refreshInFlightRef.current = false;
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
    refreshDueAtRef.current = null;
    refreshStartedAtRef.current = null;
    const started = performance.now();
    console.info("[startup] openVault:start", { vaultPath });
    void openVault(vaultPath)
      .then((result) => {
        if (!cancelled) {
          console.info("[startup] openVault:done", {
            vaultPath,
            indexed: result.indexed,
            derivedStoreReady: result.derived_store_ready,
            elapsedMs: Math.round(performance.now() - started),
          });
          setIndexBuiltOnOpen(!result.derived_store_ready);
          // Pictures of another space drawn before have their own addresses
          // from here (SPEC_THUMBNAILS.md, «Адрес картинки»).
          noteSpaceShown(result.thumbs_root);
          setThumbsRootPath(result.thumbs_root);
          setVaultReady(true);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        console.error("[OPEN_VAULT] FAILED:", msg, err);
        console.error("[startup] openVault:failed", {
          vaultPath,
          elapsedMs: Math.round(performance.now() - started),
          error: msg,
        });
        setOpenError(msg);
        setIsSyncing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [cancelGridRetry, cancelPageRetry, invalidateRouteSnapshots, vaultPath]);

  useEffect(() => {
    if (!vaultReady) {
      return;
    }
    let cancelled = false;
    let cancelPostPaint: (() => void) | null = null;
    const initialPlace = currentLocationRef.current;

    setIsSyncing(true);
    initialRouteLoadDoneRef.current = false;
    void (async () => {
      const [gridLoaded] = await Promise.all([
        loadGridSnapshotRef.current({ place: initialPlace }),
        loadTaxonomySnapshotRef.current(),
      ]);
      if (cancelled) return;
      initialRouteLoadDoneRef.current = true;
      const activePlace = currentLocationRef.current;
      const activeRouteKey = routeKeyFor(activePlace);
      lastRevalidatedRouteKeyRef.current = activeRouteKey;
      let routeCommitted = gridLoaded;
      if (activeRouteKey !== routeKeyFor(initialPlace)) {
        routeCommitted = await loadGridSnapshotRef.current({
          place: activePlace,
          preferCachedRoute: true,
        });
        if (cancelled) return;
      }
      if (routeCommitted && isTauri()) {
        void recordStartupMilestone("first_route_committed").catch(() => {});
      }
      // The first route, read or failed, is what this tab shows first (В5).
      onFirstScreenRef.current?.();
      setInitialLoadsDone(true);
      cancelPostPaint = scheduleAfterNextPaint(() => {
        if (cancelled) return;
        if (routeCommitted && isTauri()) {
          // Recorded when the feed shows cards with their content, not when
          // the route commits under skeletons (SPEC_AUDIT_FIXES.md, А8.2).
          void whenCardsRendered()
            .then(() => recordStartupMilestone("first_elements_painted"))
            .catch(() => {});
          void recordStartupMilestone("interactive").catch(() => {});
          void recordStartupMilestone("update_ready").catch(() => {});
          void startStartupMaintenance().catch((error) => {
            console.warn("Startup maintenance could not begin:", error);
          });
        }
        void startVaultSync()
          .then((started) => {
            if (!started && !cancelled) {
              setIsSyncing(false);
            }
          })
          .catch((err) => {
            if (!cancelled) {
              const msg = err instanceof Error ? err.message : String(err);
              console.error("[SYNC] FAILED TO START:", msg, err);
              setIsSyncing(false);
            }
          });
      });
    })();

    return () => {
      cancelled = true;
      cancelPostPaint?.();
    };
  }, [routeKeyFor, vaultPath, vaultReady]);

  // Filesystem catch-up plus passive thumb sweep when the person comes back to
  // Mine. The route refresh joins VaultReconciler before querying, so missed
  // notify events cannot leave Grid/Sidebar stale. The backend asks for it on
  // the focus of a tab window, once per open space and at most every 10 s;
  // showing a tab asks for nothing (SPEC_TABS.md, В42).
  const isSyncingRef = useRef(isSyncing);
  isSyncingRef.current = isSyncing;
  useEffect(() => {
    if (!vaultReady) {
      return;
    }
    const subscription = listenPage(TAB_REFRESH_REQUESTED_EVENT, () => {
      if (isSyncingRef.current) return;
      scheduleRefresh(
        { grid: true, taxonomy: true, previews: true },
        0,
        { force: true },
      );
      void sweepVaultThumbnails().catch((err) => {
        console.warn("[THUMB_SWEEP] failed:", err);
      });
    });
    return () => {
      void subscription.then((stop) => stop());
    };
  }, [scheduleRefresh, vaultReady]);

  // ── Tab memory (SPEC_TABS.md, В18, В31, В40, В78) ───────────────────────

  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  /// Another tab of this space or the world outside changed it (В18): the
  /// place follows a renamed collection, the open card a renamed card, and
  /// an open card that is gone closes. A collection that is gone sends the
  /// tab to Everything once collections are read again (the redirect above).
  const followSpaceChange = (renames: readonly SpaceRename[]) => {
    for (const rename of renames) {
      if (rename.kind !== "collection") continue;
      // Renamed here at once, so the redirect does not take the old name's
      // absence for a deletion before the collections are read again.
      setTags((current) => current.map((item) => (
        item.tag === rename.from ? { ...item, tag: rename.to } : item
      )));
      setChannels((current) => current.map((item) => (
        item.tag === rename.from ? { ...item, tag: rename.to } : item
      )));
      if (currentTagRef.current === rename.from) {
        keepDetailOnRouteChangeRef.current = selectedBlockRef.current !== null;
        followedCollectionRef.current = rename.to;
        navigateRef.current(tabLocationPath({ kind: "collection", tag: rename.to }), { replace: true });
      }
    }
    // The editor's sessions follow their renamed notes before the open card
    // does (SPEC_EDITING.md, Л4.8).
    for (const rename of renames) {
      if (rename.kind === "element") followNoteRename(rename.from, rename.to);
    }
    const open = selectedBlockRef.current;
    if (!open) return;
    const cardRename = renames.find((rename) => rename.kind === "element" && rename.from === open.slug);
    const slug = cardRename?.to ?? open.slug;
    if (cardRename) {
      setSelectedBlock((current) => (
        current && current.slug === cardRename.from ? { ...current, slug: cardRename.to } : current
      ));
    }
    void getBlock(slug)
      .then((full) => {
        // A note the editor holds stays open when it is gone: its text stays
        // in the editor, which asks the file what became of it (Л4.9).
        const held = !full && isNoteHeldForEditing(slug);
        if (held) noteMissingFromIndex(slug);
        setSelectedBlock((current) => {
          if (!current || current.slug !== slug) return current;
          // Gone: closed. Renamed: the fresh card under its new name. Still
          // there: the card on screen stays as it is.
          if (!full) return held ? current : null;
          return cardRename ? full : current;
        });
        if (!full && !held) setSelectedBlockAnchor(null);
      })
      .catch((error: unknown) => {
        console.error("Could not re-read the open card:", error);
      });
  };
  const followSpaceChangeRef = useRef(followSpaceChange);
  followSpaceChangeRef.current = followSpaceChange;

  // The place, the mode and the filter came back as the first state; the
  // open card and the scroll follow once the space is read.
  const [viewRestored, setViewRestored] = useState(restoreView === null);
  useEffect(() => {
    if (viewRestored || !initialLoadsDone) return;
    let cancelled = false;
    const finish = () => {
      if (cancelled) return;
      setViewRestored(true);
      onRestoredRef.current?.();
    };
    const card = restoreView?.open_element ?? null;
    if (!card) {
      finish();
      return;
    }
    void getBlock(card.slug)
      .then((full) => {
        if (cancelled || !full) return;
        // A card that is gone stays closed (В18). It stands at once, in its
        // window too (SPEC_ELEMENT_PEEK.md, О10).
        openDetailBlock(full, null, true);
      })
      .catch((error: unknown) => console.error("Could not reopen the tab's card:", error))
      .finally(finish);
    return () => {
      cancelled = true;
    };
  }, [initialLoadsDone, openDetailBlock, restoreView, viewRestored]);

  // ── Back and forward through the tab's places (SPEC_TABS.md, В81) ───────
  // Every place the tab comes to by itself is recorded. A step asked by the
  // tab bar goes to its place and records nothing on the way; a place that
  // is gone (a card deleted, a collection renamed) settles the step where it
  // landed.
  const placeHistoryRef = useRef<PlaceHistory>(EMPTY_PLACE_HISTORY);
  const stepTargetRef = useRef<Place | null>(null);
  const reportedHistoryRef = useRef<{ back: boolean; forward: boolean } | null>(null);
  const handleDetailCloseRef = useRef<() => void>(() => {});
  const selectedSlug = selectedBlock?.slug ?? null;
  const placeRef = useRef<Place>({ location: { kind: "everything" }, card: null });
  placeRef.current = { location: currentLocation, card: selectedSlug };

  const reportPlaceHistory = useCallback(() => {
    if (!tabPage) return;
    const directions = historyDirections(placeHistoryRef.current);
    const reported = reportedHistoryRef.current;
    if (reported?.back === directions.back && reported.forward === directions.forward) return;
    reportedHistoryRef.current = directions;
    void reportTabHistory(directions.back, directions.forward).catch((error: unknown) => {
      console.error("Could not report the tab's history:", error);
    });
  }, [tabPage]);

  // A place is read once the page settles: a route change closes the open
  // card a render later, and the new route with the old card is no place.
  useEffect(() => {
    if (!viewRestored) return;
    return afterTwoFrames(() => {
      const place = placeRef.current;
      const target = stepTargetRef.current;
      if (target !== null) {
        // On the way to a step's place only its arrival counts.
        if (!samePlace(target, place)) return;
        stepTargetRef.current = null;
      } else {
        placeHistoryRef.current = recordPlace(placeHistoryRef.current, place);
      }
      reportPlaceHistory();
    });
  }, [currentPlaceKey, reportPlaceHistory, selectedSlug, viewRestored]);

  // A step's route commits in a transition (react-router navigates inside
  // startTransition) and can land well after the card the step opens, which
  // commits at once. The step settles once the route it asked for is on
  // screen: settling earlier wrote the old route with the new card into the
  // history (В81).
  const locationKeyRef = useRef(location.key);
  locationKeyRef.current = location.key;
  const stepRouteRef = useRef<{ from: string; landed: (() => void) | null } | null>(null);
  useEffect(() => {
    const awaited = stepRouteRef.current;
    if (awaited === null || awaited.from === location.key) return;
    stepRouteRef.current = null;
    awaited.landed?.();
  }, [location.key]);

  /// Go to `target`, unless a later step took over while its card was read.
  const goToPlace = useCallback(async (target: Place, latest: () => boolean) => {
    const block = target.card === null
      ? null
      : await getBlock(target.card).catch((error: unknown) => {
        console.error("Could not read the card of a place:", error);
        return null;
      });
    if (!latest()) return;
    const current = placeRef.current;
    const routeChanges = placeKey(target.location) !== placeKey(current.location);
    if (routeChanges) {
      // The place's card opens over its route instead of being closed by it.
      if (block) keepDetailOnRouteChangeRef.current = true;
      stepRouteRef.current = { from: locationKeyRef.current, landed: null };
      navigate(tabLocationPath(target.location));
    }
    if (block) openDetailBlock(block);
    else if (!routeChanges && current.card !== null) handleDetailCloseRef.current();
  }, [navigate, openDetailBlock]);

  useEffect(() => {
    if (!tabPage || !viewRestored) return;
    let disposed = false;
    let cancelSettle: (() => void) | null = null;
    // Steps come one after another, a quick second click before the first
    // has landed included: the latest step's place is the one gone to.
    let steps = 0;
    const subscription = listenPage<TabHistoryStep>(TAB_HISTORY_GO_EVENT, (event) => {
      const step = stepPlace(placeHistoryRef.current, event.payload.forward);
      if (step === null) return;
      const seq = ++steps;
      const latest = () => !disposed && seq === steps;
      placeHistoryRef.current = step.history;
      stepTargetRef.current = step.target;
      reportPlaceHistory();
      cancelSettle?.();
      void goToPlace(step.target, latest).finally(() => {
        if (!latest()) return;
        // Whatever the step reached is on screen two frames after its route
        // landed.
        const settle = () => {
          if (!latest()) return;
          cancelSettle = afterTwoFrames(() => {
            if (!latest() || stepTargetRef.current === null) return;
            stepTargetRef.current = null;
            placeHistoryRef.current = settlePlace(placeHistoryRef.current, placeRef.current);
            reportPlaceHistory();
          });
        };
        const awaited = stepRouteRef.current;
        if (awaited === null) settle();
        else awaited.landed = settle;
      });
    });
    return () => {
      disposed = true;
      cancelSettle?.();
      stepRouteRef.current = null;
      void subscription.then((stop) => stop());
    };
  }, [goToPlace, reportPlaceHistory, tabPage, viewRestored]);

  // The scroll comes back once its card is in the feed: pages are read on
  // until it is, and a card that is gone leaves the feed at its top (В18).
  // Another place before that drops it; Graph on the same place keeps it
  // until the feed comes back (SPEC_GRAPH_VIEW.md, «Возврат из графа»).
  const [pendingScroll, setPendingScroll] = useState<{ anchor: ScrollAnchor; routeKey: string } | null>(() => (
    restoreView?.scroll_anchor
      ? {
          anchor: restoreView.scroll_anchor,
          routeKey: placeKey(restoreView.location),
        }
      : null
  ));
  const pendingScrollRef = useRef(pendingScroll);
  pendingScrollRef.current = pendingScroll;
  // Pages asked for on the scroll's behalf: bounded, so a feed that never
  // brings the card back cannot be read forever.
  const scrollRestorePagesRef = useRef(0);
  const scrollRestoreAnchor = useMemo(() => (
    pendingScroll && blocks.some((item) => item.slug === pendingScroll.anchor.slug)
      ? pendingScroll.anchor
      : null
  ), [blocks, pendingScroll]);
  useEffect(() => {
    if (!pendingScroll || !initialLoadsDone) return;
    if (currentPlaceKey !== pendingScroll.routeKey || gridLoadError !== null) {
      setPendingScroll(null);
      return;
    }
    // Graph shows the place without its feed: no page is read for a scroll
    // until the feed is back.
    if (feedViewMode !== "grid") return;
    if (!gridRouteSnapshotReady || scrollRestoreAnchor || loadingMoreBlocks) return;
    if (hasMoreBlocks && scrollRestorePagesRef.current < SCROLL_RESTORE_PAGE_LIMIT) {
      scrollRestorePagesRef.current += 1;
      void loadMoreBlocks();
      return;
    }
    setPendingScroll(null);
  }, [
    appliedRouteLoadId,
    currentPlaceKey,
    feedViewMode,
    gridLoadError,
    gridRouteSnapshotReady,
    hasMoreBlocks,
    initialLoadsDone,
    loadMoreBlocks,
    loadingMoreBlocks,
    pendingScroll,
    scrollRestoreAnchor,
  ]);
  const handleScrollAnchorRestored = useCallback(() => setPendingScroll(null), []);

  // Where the feed stands, read when a report goes out.
  const readScrollPositionRef = useRef<(() => ScrollAnchor | null) | null>(null);
  const reporterRef = useRef<TabViewReporter | null>(null);
  const handleScrollPositionChange = useCallback((read: () => ScrollAnchor | null) => {
    readScrollPositionRef.current = read;
    reporterRef.current?.schedule();
  }, []);
  const tabViewInputRef = useRef({ currentLocation, feedViewMode, mainViewMode, selectedBlock, sidebarSearchQuery });
  tabViewInputRef.current = { currentLocation, feedViewMode, mainViewMode, selectedBlock, sidebarSearchQuery };
  const readTabView = useCallback((): TabView => {
    const input = tabViewInputRef.current;
    return {
      location: input.currentLocation,
      mode: input.mainViewMode,
      open_element: input.selectedBlock
        ? {
          slug: input.selectedBlock.slug,
          // The card's visible title, else its label without folder or
          // extension (SPEC_DISPLAY_TITLE.md; SPEC_TABS.md, В47).
          title: getNavigationLabel(input.selectedBlock),
        }
        : null,
      // A scroll still on its way back is what the tab remembers. Graph takes
      // the feed off the page, and the reader it left still answers for the
      // place it stood on: only the waiting anchor stands for the feed there
      // (SPEC_GRAPH_VIEW.md, «Возврат из графа»).
      scroll_anchor: pendingScrollRef.current?.anchor
        ?? (input.feedViewMode === "grid" ? readScrollPositionRef.current?.() ?? null : null),
      collection_filter: input.sidebarSearchQuery,
    };
  }, []);

  // The tab reports its memory once restored: at most every
  // TAB_VIEW_REPORT_DEBOUNCE_MS, and at once when hidden or closed (В31,
  // В40). Menus, dialogs, search, editors, selection and history are not
  // part of it (В30).
  useEffect(() => {
    if (!tabPage || !viewRestored) return;
    const reporter = createTabViewReporter({
      read: readTabView,
      send: reportTabView,
      lastReported: savedViewRef.current,
    });
    reporterRef.current = reporter;
    reporter.schedule();
    const onPageHide = () => reporter.flush();
    window.addEventListener("pagehide", onPageHide);
    const visibility = listenPage<TabVisibility>(TAB_VISIBILITY_CHANGED_EVENT, (event) => {
      if (!event.payload.visible) reporter.flush();
    });
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      void visibility.then((stop) => stop());
      reporter.dispose();
      reporterRef.current = null;
    };
  }, [readTabView, tabPage, viewRestored]);
  useEffect(() => {
    reporterRef.current?.schedule();
  }, [currentPlaceKey, mainViewMode, pendingScroll, selectedBlock?.slug, sidebarSearchQuery]);
  // What the tab says, its place or its open card (В47), goes out at once:
  // the tab's label changes with the top row's path, not up to a report's
  // interval later (user's remark of 23.10.2026).
  const selectedBlockLabel = selectedBlock ? getNavigationLabel(selectedBlock) : null;
  useEffect(() => {
    reporterRef.current?.flush();
  }, [currentPlaceKey, selectedBlock?.slug, selectedBlockLabel]);

  // The space was opened from outside and this tab shows it (В72).
  useEffect(() => {
    if (!tabPage) return;
    const subscription = listenPage(TAB_GO_EVERYTHING_EVENT, () => {
      setPendingScroll(null);
      setSelectedBlock(null);
      setSelectedBlockAnchor(null);
      navigateRef.current("/");
    });
    return () => {
      void subscription.then((stop) => stop());
    };
  }, [tabPage]);

  useEffect(() => {
    if (!vaultReady) {
      return;
    }
    if (!initialRouteLoadDoneRef.current) {
      return;
    }
    const routeKey = routeKeyFor(currentLocation);
    if (lastRevalidatedRouteKeyRef.current === routeKey) {
      return;
    }
    lastRevalidatedRouteKeyRef.current = routeKey;
    void loadGridSnapshotRef.current({
      place: currentLocation,
      preferCachedRoute: true,
    });
  }, [currentLocation, routeKeyFor, vaultReady]);

  useEffect(() => {
    if (!vaultReady) {
      return;
    }

    const unlistenFns: Array<Promise<() => void>> = [];

    unlistenFns.push(listenPage<BlockAddedEvent>("element:added", (event) => {
      // The very first card this space ever saved gets its one sentence about
      // being a file (О19): the feed was empty, the marker was never shown.
      // The lead tab alone marks it (SPEC_TABS.md, В19).
      if (leadRef.current && firstCardPendingRef.current && blocksRef.current.length === 0) {
        firstCardPendingRef.current = false;
        setFirstCardSlug(event.payload.slug);
        void completeFirstCardMarker().catch(() => {});
      }
      invalidateRoutesForTags(event.payload.tags);
      scheduleRefresh({
        grid: currentTagRef.current === undefined || event.payload.tags.includes(currentTagRef.current),
        taxonomy: true,
        previews: true,
      });
    }));

    unlistenFns.push(listenPage<BlockRemovedEvent>("element:removed", (event) => {
      invalidateRoutesForTags(event.payload.tags);
      scheduleRefresh({
        grid: currentTagRef.current === undefined || event.payload.tags.includes(currentTagRef.current),
        taxonomy: true,
        previews: true,
      });
    }));

    unlistenFns.push(listenPage<BlockRenamedEvent>("element:renamed", (event) => {
      // The editor's session of the note follows it first (SPEC_EDITING.md,
      // Л4.8).
      followNoteRename(event.payload.old_slug, event.payload.new_slug);
      invalidateRouteSnapshots();
      setSelectedBlock((current) => {
        if (!current || current.slug !== event.payload.old_slug) {
          return current;
        }
        return {
          ...current,
          slug: event.payload.new_slug,
        };
      });
      void getBlock(event.payload.new_slug)
        .then((full) => {
          if (!full) {
            return;
          }
          setSelectedBlock((current) => {
            if (!current) {
              return current;
            }
            if (
              current.slug !== event.payload.old_slug
              && current.slug !== event.payload.new_slug
            ) {
              return current;
            }
            return full;
          });
        })
        .catch((error) => {
          console.error("Failed to refresh renamed block:", error);
        });
      scheduleRefresh({
        grid: true,
        previews: true,
      }, 0);
    }));

    unlistenFns.push(listenPage<ThumbUpdatedEvent>("thumb:updated", (event) => {
      if (event.payload.path && event.payload.path !== vaultPathRef.current) return;
      invalidateRouteSnapshots();
      const shown = blocksRef.current.find((block) => block.slug === event.payload.slug);
      if (shown) {
        feedPatchQueueRef.current?.note([shown.id], "preview");
      } else {
        rememberUnseenPreview(unseenPreviewSlugsRef.current, event.payload.slug, Date.now());
      }
      // Sidebar preview cache-buster (its own version ref, applied on the next
      // previews refresh below).
      bumpThumbVersion(event.payload.slug);
      // Also refresh pixels when the file was replaced at the same path.
      bumpFeedThumbVersion(event.payload.slug);
      scheduleRefresh({ previews: true });
    }));

    unlistenFns.push(listenPage<VaultChangedEvent>("vault-changed", (event) => {
      if (event.payload.path !== vaultPathRef.current) {
        return;
      }
      // Preview producers already invalidated individual rows above. Other
      // surfaces still receive the legacy vault notification.
      if (event.payload.preview_only) return;
      // Another tab of this space, or the world outside, changed it: this
      // tab's place and open card follow renames and leave what is gone
      // (SPEC_TABS.md, В15, В18).
      followSpaceChangeRef.current(event.payload.renames ?? []);
      // A command of another tab names the cards it changed: this tab reads
      // those rows. News without the names is read in full (SPEC_FRONTEND.md,
      // «Обновление ленты»).
      const cards = event.payload.elements ?? null;
      if (cards === null) {
        invalidateRouteSnapshots();
      } else {
        dropCachedRoutes();
        feedPatchQueueRef.current?.note(cards, "news");
      }
      followSpaceNews(cards === null);
    }));

    unlistenFns.push(listenPage<TabVisibility>(TAB_VISIBILITY_CHANGED_EVENT, (event) => {
      if (event.payload.visible) readWhatWasHeardWhileHidden();
    }));

    unlistenFns.push(listenPage<VaultSyncStartedEvent>("vault-sync-started", (event) => {
      if (event.payload.path === vaultPathRef.current) {
        setIsSyncing(true);
      }
    }));

    unlistenFns.push(listenPage<VaultSyncProgressEvent>("vault-sync-progress", (event) => {
      if (event.payload.path !== vaultPathRef.current) return;
      setSyncProgress({ processed: event.payload.processed, total: event.payload.total });
    }));

    // Queued arrives before the index pass's `vault-sync-finished`, so the
    // opening notice passes from notes to previews without a gap.
    unlistenFns.push(listenPage<DerivedPreviewQueuedEvent>("derived-preview-queued", (event) => {
      if (event.payload.path !== vaultPathRef.current) return;
      setPreviewPass((pass) => pass ?? { count: null });
    }));

    unlistenFns.push(listenPage<DerivedPreviewProgressEvent>("derived-preview-progress", (event) => {
      if (event.payload.path !== vaultPathRef.current) return;
      setPreviewPass({ count: { processed: event.payload.processed, total: event.payload.total } });
    }));

    unlistenFns.push(listenPage<DerivedPreviewFinishedEvent>("derived-preview-finished", (event) => {
      if (event.payload.path !== vaultPathRef.current) return;
      setPreviewPass(null);
    }));

    unlistenFns.push(listenPage<VaultSyncFinishedEvent>("vault-sync-finished", (event) => {
      if (event.payload.path !== vaultPathRef.current) {
        return;
      }
      setIsSyncing(false);
      setSyncProgress(null);
      setCloudAdviceToken((token) => token + 1);
      if (event.payload.error) {
        setIndexingError(event.payload.error);
        return;
      }
      // The only answer to a failed index pass is one that finishes (Д2.4).
      setIndexingError(null);
      invalidateRouteSnapshots();
      setIndexRereadAfterLoadId(loadRequestIdRef.current);
      if (indexBuiltOnOpen) {
        void reloadAllSnapshots("news").finally(() => {
          setIndexBuiltOnOpen(false);
        });
        return;
      }
      // Read what the pass found at once rather than after the refresh
      // debounce: until then the feed shows the snapshot from before it.
      scheduleRefresh({
        grid: true,
        taxonomy: true,
        previews: true,
      }, 0, { force: true });
    }));

    return () => {
      for (const unlisten of unlistenFns) {
        unlisten.then((fn) => fn());
      }
    };
  }, [bumpThumbVersion, bumpFeedThumbVersion, followSpaceNews, invalidateRouteSnapshots, indexBuiltOnOpen, invalidateRoutesForTags, readWhatWasHeardWhileHidden, reloadAllSnapshots, scheduleRefresh, vaultReady]);

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
        refreshDueAtRef.current = null;
      }
      if (gridRetryTimerRef.current !== null) {
        window.clearTimeout(gridRetryTimerRef.current);
        gridRetryTimerRef.current = null;
      }
      if (pageRetryTimerRef.current !== null) {
        window.clearTimeout(pageRetryTimerRef.current);
        pageRetryTimerRef.current = null;
      }
    };
  }, []);

  // ── Vault switching ──────────────────────────────────────────────────────

  const handleSwitchVault = useCallback(async () => {
    const selected = await openDialog({ directory: true, multiple: false, canCreateDirectories: true });
    if (!selected) return;
    // Over the image preview the picture goes only with the space: the same
    // folder chosen again changes nothing (user's decision of 15.11.2026).
    if (imagePreviewOpenRef.current && selected === vaultPath) return;
    await selectVault(selected);
    navigate("/", { replace: true });
    onVaultSelected(selected);
  }, [navigate, onVaultSelected, vaultPath]);

  // A space chosen with ⌘ in the switcher opens in a new tab of this window;
  // this tab keeps its own (SPEC_TABS.md, В52).
  const openSpaceInNewTab = useCallback((vaultId: string) => {
    void newTab(vaultId).catch((error: unknown) => {
      logTabBarFailure("open a new tab", error);
    });
  }, []);

  // Search overlay opens above any surface, including an open Detail
  // (SPEC_SEARCH_OVERLAY.md); the modal Dialog owns the keyboard while open.
  const toggleSearchOverlay = useCallback(() => {
    setSearchOverlayOpen((open) => !open);
  }, []);

  const handleSearchOverlayOpenBlock = useCallback((block: LightElement) => {
    setSearchOverlayOpen(false);
    openDetailBlock(block);
  }, [openDetailBlock]);

  // ⇧⌘F shows the sidebar first: beside the feed it opens a collapsed one,
  // over the feed it brings the sidebar over (SPEC_NARROW_WINDOW.md, У11).
  const openSidebarOverlay = sidebarOverlay.openOverlay;
  const focusSidebarSearch = useCallback(() => {
    if (sidebarNarrow) {
      // A key's, the shortcut's or the View menu's: the sidebar stands at
      // once (SPEC_MOTION_LEVELS.md, УД4).
      openSidebarOverlay(true);
    } else if (sidebarCollapsed) {
      toggleCollapsed(true);
    }
    setSidebarSearchFocusSequence((sequence) => sequence + 1);
  }, [openSidebarOverlay, sidebarCollapsed, sidebarNarrow, toggleCollapsed]);

  useLayoutEffect(() => {
    if (!sidebarShown) return;
    if (sidebarSearchFocusSequence <= lastSidebarSearchFocusSequenceRef.current) return;
    const input = sidebarSearchInputRef.current;
    if (!input) return;
    lastSidebarSearchFocusSequenceRef.current = sidebarSearchFocusSequence;
    input.focus({ preventScroll: true });
    input.select();
  }, [sidebarShown, sidebarSearchFocusSequence]);

  const handleSidebarSearchChange = useCallback((query: string) => {
    setSidebarSearchQuery(query);
  }, []);

  const handleClearSidebarSearch = useCallback(() => {
    setSidebarSearchQuery("");
    sidebarSearchInputRef.current?.focus({ preventScroll: true });
  }, []);

  const handleSurfaceSearchShortcut = useCallback((
    target: SurfaceSearchShortcutTarget,
    input: PreviewCommandInput = "key",
  ) => {
    // Over the image preview both searches take the picture away first: by a
    // key at once, by the tab bar's button after it has faded, the scrim
    // handed over to the search as it stands (user's decision of 15.11.2026).
    if (imagePreviewOpenRef.current) {
      if (target === "sidebar") {
        runPastImagePreview(input, focusSidebarSearch);
        return;
      }
      runPastImagePreview(input, () => {
        setSearchScrimHandedOver(input === "pointer");
        setSearchOverlayOpen(true);
      }, "stays");
      return;
    }
    const active = document.activeElement;
    // Focus inside the search overlay must not swallow the shortcut: a repeat
    // Cmd+F closes the overlay (SPEC_SEARCH_OVERLAY.md). An open card is a
    // surface the overlay opens over, not an overlay of its own (user's report
    // of 07.10.2026: Cmd+F did nothing over an open card); a dialog, menu or
    // preview above it keeps owning the keyboard.
    const insideSearchOverlay =
      active instanceof Element && active.closest("[data-search-overlay]") !== null;
    if (!insideSearchOverlay && isDetailShortcutBlockedTarget(active)) return;
    if (target === "sidebar") {
      focusSidebarSearch();
      return;
    }
    toggleSearchOverlay();
  }, [focusSidebarSearch, runPastImagePreview, toggleSearchOverlay]);

  useEffect(() => {
    let cancelled = false;
    const unlisten = listenPage<SurfaceSearchShortcutPayload>(
      "surface-search-shortcut",
      (event) => {
        if (cancelled) return;
        if (event.payload === "main-button") {
          // The tab bar's search button: a press, which moves by the level
          // (SPEC_MOTION_LEVELS.md, УД4, п. 2).
          notePointerCommand();
          handleSurfaceSearchShortcut("main", "pointer");
          return;
        }
        // Find Elements and Find Collections of the native menu: a key, so
        // the search opens and closes at once (SPEC_MOTION_LEVELS.md, М6).
        noteNativeMenuCommand();
        handleSurfaceSearchShortcut(event.payload);
      },
    );
    return () => {
      cancelled = true;
      unlisten.then((fn) => fn());
    };
  }, [handleSurfaceSearchShortcut]);

  // The View menu's Hide Sidebar (⌃⌘S), the two-finger swipe and the tab
  // bar's button change the window's sidebar in the backend; the change
  // arrives here as `window-sidebar-changed` (SPEC_TABS.md, В56).

  /// ⌘-click and ⇧⌘-click: the place in a new tab or a new window of this
  /// space, in this tab's mode (SPEC_TABS.md, В82).
  const openPlaceElsewhere = useCallback((
    place: TabLocation,
    card: LightElement | null,
    newWindow: boolean,
  ) => {
    const view: TabView = {
      location: place,
      mode: mainViewMode,
      open_element: card ? { slug: card.slug, title: getNavigationLabel(card) } : null,
      scroll_anchor: null,
      collection_filter: "",
    };
    void openPlace(view, newWindow).catch((error: unknown) => {
      logTabBarFailure(newWindow ? "open a new window" : "open a new tab", error);
    });
  }, [mainViewMode]);
  const handleOpenBlockElsewhere = useCallback(
    (block: LightElement, newWindow: boolean) => openPlaceElsewhere(currentLocation, block, newWindow),
    [currentLocation, openPlaceElsewhere],
  );
  const handleOpenRouteElsewhere = useCallback((to: string, newWindow: boolean) => {
    openPlaceElsewhere(tabLocationFromPath(to), null, newWindow);
  }, [openPlaceElsewhere]);

  // ── Cards dragged onto the tab bar (SPEC_TABS.md, В86) ─────────────────
  // A tab each, as `openPlaceElsewhere` makes one: this space, the card open
  // over this tab's place, in this tab's mode.
  const cardTitleOf = useCallback((slug: string) => {
    const block = blocks.find((candidate) => candidate.slug === slug)
      ?? renderedDragBlocks.find((candidate) => candidate.slug === slug);
    return block ? getNavigationLabel(block) : getFileName({ slug });
  }, [blocks, renderedDragBlocks]);
  /// A tab each for dragged cards (В86, п. 5): the grabbed card's first, the
  /// rest in the feed's order.
  const cardTabViews = useCallback((slugs: readonly string[], grabbed: string): TabView[] => (
    cardTabsOrder(slugs, blocks.map((block) => block.slug), grabbed).map((slug) => ({
      location: currentLocation,
      mode: mainViewMode,
      open_element: { slug, title: cardTitleOf(slug) },
      scroll_anchor: null,
      collection_filter: "",
    }))
  ), [blocks, cardTitleOf, currentLocation, mainViewMode]);
  const cardDragInput = useMemo((): CardDragAcrossInput | null => {
    if (!blockDragActive || blockDragSlug === null) return null;
    const slugs = blockDragSlugs.length > 0 ? blockDragSlugs : [blockDragSlug];
    const views = cardTabViews(slugs, blockDragSlug);
    const stacked = renderedDragBlocks.slice(0, DRAG_STACK_DEPTH);
    return {
      drag: blockDragNumber,
      title: cardTitleOf(blockDragSlug),
      views,
      slugs,
      thumbnail: blockDragFromThumbnail,
      confirm: asksBeforeOpening(views.length),
      stack: vaultPath && stacked.length > 0
        ? {
            elements: stacked,
            thumb_versions: stacked.map((block) => feedThumbVersions.get(block.slug) ?? null),
            look: outsideLook(vaultPath, thumbsRootPath),
          }
        : null,
    };
  }, [
    blockDragActive,
    blockDragFromThumbnail,
    blockDragNumber,
    blockDragSlug,
    blockDragSlugs,
    cardTabViews,
    cardTitleOf,
    feedThumbVersions,
    renderedDragBlocks,
    thumbsRootPath,
    vaultPath,
  ]);
  const cardDrag = useCardDragAcrossWindows({ enabled: tabPage, drag: cardDragInput });
  /// `Open N tabs?` for cards let go over this window's bar, from this window
  /// or another (В86, п. 6): the backend asks the window the tabs come in.
  const [cardTabsAsked, setCardTabsAsked] = useState<number | null>(null);
  /// The collection row under cards dragged in another window, or the open
  /// collection's feed under a thumbnail's card (ПК4).
  const [remoteDropRowKey, setRemoteDropRowKey] = useState<string | null>(null);
  const [remoteFeedOver, setRemoteFeedOver] = useState(false);
  /// The sidebar's filter under cards dragged in another window: they found
  /// an untitled collection there (decision of 16.11.2026).
  const [remoteSearchOver, setRemoteSearchOver] = useState(false);
  const foundRemoteRef = useRef<(slugs: string[]) => void>(() => undefined);
  const attachRemoteRef = useRef<(slugs: string[], tag: string) => void>(() => undefined);
  const attachRemoteToOpenRef = useRef<(slugs: string[], tag: string) => void>(() => undefined);
  useEffect(() => {
    if (!tabPage) return;
    const subscriptions = [
      listenPage<ElementDragOver>(CARD_DRAG_OVER_EVENT, (event) => {
        const { point, thumbnail } = event.payload;
        const row = point ? collectionRowAt(point.x, point.y) : null;
        setRemoteDropRowKey(row);
        setRemoteSearchOver(row === null && point !== null && sidebarSearchAt(point.x, point.y));
        // The rows answer first, as under this page's own drag; the feed of
        // the open collection takes a thumbnail's card, as its own does.
        setRemoteFeedOver(row === null && point !== null && thumbnail && openCollectionAt(point.x, point.y) !== null);
      }),
      listenPage<ElementDragDrop>(CARD_DRAG_DROP_EVENT, (event) => {
        setRemoteDropRowKey(null);
        setRemoteFeedOver(false);
        setRemoteSearchOver(false);
        const { point, slugs, thumbnail } = event.payload;
        const row = collectionRowAt(point.x, point.y);
        if (row !== null) {
          attachRemoteRef.current(slugs, row.slice(4));
          return;
        }
        if (sidebarSearchAt(point.x, point.y)) {
          foundRemoteRef.current(slugs);
          return;
        }
        const open = thumbnail ? openCollectionAt(point.x, point.y) : null;
        if (open !== null) attachRemoteToOpenRef.current(slugs, open);
      }),
      listenPage<ElementTabsConfirm>(CARD_TABS_CONFIRM_EVENT, (event) => setCardTabsAsked(event.payload.count)),
    ];
    return () => {
      for (const subscription of subscriptions) void subscription.then((unlisten) => unlisten(), () => undefined);
    };
  }, [tabPage]);
  const answerCardTabsAsked = useCallback((open: boolean) => {
    setCardTabsAsked(null);
    answerCardTabs(open).catch((error: unknown) => logTabBarFailure("open the elements in new tabs", error));
  }, []);

  const handleOpenSettings = useCallback((section?: SettingsSection) => {
    void openSettingsWindow(section).catch((error: unknown) => {
      logTabBarFailure("open Settings", error);
    });
  }, []);

  // Graph takes the feed off the page; the feed's card at its top waits as
  // the scroll to come back to, the same anchor a restored tab returns to
  // (SPEC_GRAPH_VIEW.md, «Возврат из графа»). An author's feed has no graph
  // and stays on the page.
  const feedViewModeRef = useRef(feedViewMode);
  feedViewModeRef.current = feedViewMode;
  const handleMainViewModeChange = useCallback((next: MainViewMode) => {
    // The other view takes the place of the feed under the card's window: it
    // lands nowhere (SPEC_ELEMENT_PEEK.md, О11).
    if (feedViewModeRef.current !== next) setPeekExit("switch");
    if (
      feedViewModeRef.current === "grid"
      && next === "graph"
      && currentLocationRef.current.kind !== "author"
      && !pendingScrollRef.current
    ) {
      const anchor = readScrollPositionRef.current?.() ?? null;
      if (anchor) {
        // Each return gets its own bound of pages to find the card in.
        scrollRestorePagesRef.current = 0;
        setPendingScroll({ anchor, routeKey: currentPlaceKeyRef.current });
      }
    }
    setMainViewMode(next);
  }, []);

  // The settings window writes localStorage (shared per origin) and emits
  // this event; re-read the changed key and update the affected state.
  useEffect(() => {
    let cancelled = false;
    const unlisten = listenPage<SettingsChangedPayload>(SETTINGS_CHANGED_EVENT, (event) => {
      if (cancelled) return;
      adoptSettingsChange(event.payload);
      const { key } = event.payload;
      if (key === THEME_STORAGE_KEY) {
        applyTheme(getStoredTheme());
      } else if (key === MOTION_LEVEL_STORAGE_KEY) {
        // The motion level chosen in Settings (SPEC_MOTION_LEVELS.md, НС4).
        reloadMotionLevel();
      } else if (key === BOTTOM_ACTION_BAR_HIDDEN_STORAGE_KEY) {
        setBottomActionBarHidden(getStoredBottomActionBarHidden());
      } else if (key === GRAPH_PREFERENCES_STORAGE_KEY) {
        reloadGraphPreferences();
      } else if (key === GRAPH_COLLECTION_ENTRY_STORAGE_KEY) {
        reloadGraphCollectionEntry();
      } else if (key === CARD_RADIUS_STORAGE_KEY) {
        applyCardRadius(getStoredCardRadius());
      } else if (key === DENSITY_STORAGE_KEY) {
        applyDensity(getStoredDensity());
      } else if (key === FEED_SORT_STORAGE_KEY || key === FEED_SHOW_STORAGE_KEY) {
        // Sort and Show chosen in another tab (SPEC_DEEP_AUDIT.md, Е6.7).
        reloadFeedDisplay();
      } else if (key === CARD_VIEW_STORAGE_KEY) {
        // SPEC_ELEMENT_PEEK.md, О1: the open card's view chosen in another tab.
        reloadCardView();
      } else if (key === PEEK_WIDTH_STORAGE_KEY) {
        // SPEC_ELEMENT_PEEK.md, О3: the Peek window's width chosen in another tab.
        reloadPeekWidth();
      } else if (key === CONTENT_FONT_STORAGE_KEY) {
        applyContentFont(getStoredContentFont());
      } else if (key === INTERFACE_FONT_STORAGE_KEY) {
        // Card metrics are measured with the interface font and resolved at
        // module load — a reload re-derives them and drops stale caches.
        applyInterfaceFont(getStoredInterfaceFont());
        window.location.reload();
      }
    });
    return () => {
      cancelled = true;
      unlisten.then((fn) => fn());
    };
  }, []);

  // Global keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      // Dev button styles (src/lib/buttonStyle.ts): step the buttons of
      // this window.
      if (commandPressed("flip-buttons", e)) {
        e.preventDefault();
        flipWindowButtonStyleHere();
        return;
      }
      if (commandPressed("toggle-sidebar", e)) {
        // The native View menu owns this accelerator in packaged Mine. Letting
        // WKWebView handle the same keydown would toggle the sidebar twice.
        if (isTauri()) return;
        e.preventDefault();
        runPastImagePreview("key", () => toggleSidebar(true));
        return;
      }
      const searchSurface = commandPressed("find-collections", e)
        ? "sidebar"
        : commandPressed("find-elements", e)
          ? "main"
          : null;
      if (searchSurface) {
        // Opens over an open card too; only a layer above the card holds it.
        // The image preview lets it through and goes first (15.11.2026).
        if (!isImagePreviewTarget(e.target) && isDetailShortcutBlockedTarget(e.target)) return;
        e.preventDefault();
        handleSurfaceSearchShortcut(searchSurface);
        return;
      }
      if (isEditableKeyboardTarget(e.target)) return;
      const historyDirection = historyDirectionForShortcut(e);
      if (historyDirection !== null) {
        if (isDetailShortcutBlockedTarget(e.target)) return;
        e.preventDefault();
        navigate(historyDirection);
        return;
      }
      if (commandPressed("element-menu-open", e) && renderedDetailBlock) {
        if (isDetailShortcutBlockedTarget(e.target)) return;
        e.preventDefault();
        setDetailMenuOpenRequestSequence((current) => current + 1);
        return;
      }
      if (commandPressed("copy-path", e) && selectedBlock) {
        if (isDetailShortcutBlockedTarget(e.target)) return;
        e.preventDefault();
        copyTextToClipboard(blockMarkdownPath(vaultPath, selectedBlock.slug), COPY_PATH_FAILED_TITLE);
        return;
      }
      // Over the image preview ⇧⌘N takes the picture away and runs, ⇧⌘O asks
      // for a folder over it (user's decision of 15.11.2026).
      if (isImagePreviewTarget(e.target)) {
        if (commandPressed("switch-space", e)) {
          e.preventDefault();
          void handleSwitchVault();
        } else if (commandPressed("new-collection", e)) {
          e.preventDefault();
          runPastImagePreview("key", () => beginCreateCollection(true));
        }
        return;
      }
      if (isOverlayKeyboardTarget(e.target)) return;
      if (commandPressed("switch-space", e)) {
        e.preventDefault();
        handleSwitchVault();
      } else if (commandPressed("new-collection", e)) {
        e.preventDefault();
        beginCreateCollection(true);
      }
      // Cmd+, is owned by the native "Settings…" menu item (NSMenu key
      // equivalent) — it never reaches the webview keydown handler.
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [
    handleSurfaceSearchShortcut,
    handleSwitchVault,
    navigate,
    renderedDetailBlock,
    runPastImagePreview,
    selectedBlock,
    toggleSidebar,
    vaultPath,
  ]);

  // ── Block navigation ──────────────────────────────────────────────────────

  const handleBlockClick = useCallback((block: LightElement) => {
    openDetailBlock(block);
  }, [openDetailBlock]);

  const handleDetailClose = useCallback((options?: MotionOptions) => {
    if (!selectedBlock || detailChromeClosing) return;
    // A handler may hand its event in: only an explicit `byKey` counts.
    const byKey = options?.byKey === true;
    // The closed full page stays drawn exactly as long as the top rows fade
    // out, Отклик's leaving; Off and a key hold it not at all (В1, Р3).
    const holdMs = roleMs("response", "exit", { byKey });
    requestGridFocusRestore(selectedBlock.slug);
    setSelectedBlockAnchor(null);
    setDetailChromeEntered(false);
    setTopRowsByKey(byKey);
    if (holdMs === 0) {
      // Nothing fades: the closed page is not held (В1).
      setSelectedBlock(null);
      cancelPendingDetailClose();
      return;
    }
    setClosingDetailBlock(selectedBlock);
    setClosingDetailTags(selectedBlockTags);
    setDetailChromeClosing(true);
    setSelectedBlock(null);
    if (detailCloseTimerRef.current !== null) {
      window.clearTimeout(detailCloseTimerRef.current);
    }
    detailCloseTimerRef.current = window.setTimeout(() => {
      detailCloseTimerRef.current = null;
      cancelPendingDetailClose();
    }, holdMs);
  }, [
    selectedBlock,
    selectedBlockTags,
    detailChromeClosing,
    cancelPendingDetailClose,
    requestGridFocusRestore,
  ]);
  handleDetailCloseRef.current = handleDetailClose;

  // SPEC_ELEMENT_PEEK.md, О5: over the card's window the top row's view
  // switch works as with no card open; the window closes with it and fades
  // down over the other view (О11).
  const handleTopRowViewModeChange = useCallback((next: MainViewMode) => {
    if (selectedBlockRef.current && detailViewRef.current === "peek") {
      handleDetailClose();
    }
    handleMainViewModeChange(next);
  }, [handleDetailClose, handleMainViewModeChange]);

  // SPEC_ELEMENT_PEEK.md, О9, О16: the open card goes back to its
  // window, which stands at its place at once.
  const givePeekBack = useCallback((slug: string) => {
    peekOpeningSequenceRef.current += 1;
    setPeekOpening({ sequence: peekOpeningSequenceRef.current, slug, from: "full", restored: false });
    setPeekExit("return");
    setCardHandover("toWindow");
  }, []);

  // SPEC_ELEMENT_PEEK.md, О17: the window's way to the full page, by
  // its button or the right part's width.
  const sendPeekToFull = useCallback(() => {
    setPeekExit("expand");
    setCardHandover("toFull");
  }, []);

  // The window handed the card over: the full page stands, or is gone, in
  // this commit, and the top rows change with it at once (В1). The full page
  // takes the keyboard the window held: the window stood out of reach on its
  // way, so the focus fell to the page (М9).
  const handleCardHandOver = useCallback((to: "full" | "window") => {
    setCardHandover(null);
    setTopRowsByKey(true);
    if (to !== "full") return;
    queueMicrotask(() => {
      const active = document.activeElement;
      if (active === null || active === document.body) focusOpenCardRoot();
    });
  }, []);

  // A card that closes or changes hands nothing over.
  useEffect(() => {
    if (!selectedBlock) setCardHandover(null);
  }, [selectedBlock]);

  // SPEC_ELEMENT_PEEK.md, О1, О9 (user's decision of 30.10.2026): the
  // open card's buttons choose «Element view» as the Display panel does, stored
  // and told to every tab and window, and this card follows it at once.
  const chooseOpenCardView = useCallback((next: CardView) => {
    setCardView(next);
    broadcastSettingsChange(CARD_VIEW_STORAGE_KEY);
    setDetailCardView(next);
  }, []);

  // SPEC_ELEMENT_PEEK.md, О9, О16, О17: Full page chosen; the window
  // goes to the full page, its edges to the right part's, and the same card
  // stands full page at any width of the right part.
  const handlePeekExpand = useCallback(() => {
    sendPeekToFull();
    chooseOpenCardView("full");
  }, [chooseOpenCardView, sendPeekToFull]);

  // SPEC_ELEMENT_PEEK.md, О9, О16: Peek chosen; the full page gives the
  // card to its window, and the right part's width decides from now on.
  const handlePeekCollapse = useCallback(() => {
    const open = selectedBlockRef.current;
    if (!open) return;
    givePeekBack(open.slug);
    chooseOpenCardView("peek");
  }, [chooseOpenCardView, givePeekBack]);

  // SPEC_ELEMENT_PEEK.md, О16 (user's decision of 30.10.2026): the
  // right part's width alone decides whether a card standing by Peek is in
  // its window or full page, live, both ways. Heard as the right part places
  // itself, in the frame its width changes.
  const handlePeekAreaWidth = useCallback((width: number) => {
    const holds = peekAreaHoldsWindow(width);
    if (holds === peekAreaHoldsRef.current) return;
    const chosen = detailCardViewRef.current;
    const before = openCardView({ chosen, areaHolds: peekAreaHoldsRef.current });
    const after = openCardView({ chosen, areaHolds: holds });
    peekAreaHoldsRef.current = holds;
    const open = selectedBlockRef.current;
    if (!open) return;
    if (before !== after) {
      if (after === "peek") givePeekBack(open.slug);
      else sendPeekToFull();
    }
    setDetailAreaHolds(holds);
  }, [givePeekBack, sendPeekToFull]);

  // SPEC_ELEMENT_PEEK.md, О10: the input that opened a card decides how
  // its window comes.
  useEffect(() => listenPeekInput(), []);

  const handleScrollToTop = useCallback(() => {
    if (selectedBlock) {
      if (detailChromeClosing) return;
      const holdMs = roleMs("response", "exit");
      setSelectedBlockAnchor(null);
      setDetailChromeEntered(false);
      setTopRowsByKey(false);
      if (holdMs === 0) {
        setSelectedBlock(null);
        setScrollToTopSignal((n) => n + 1);
        cancelPendingDetailClose();
        return;
      }
      setClosingDetailBlock(selectedBlock);
      setClosingDetailTags(selectedBlockTags);
      setDetailChromeClosing(true);
      setSelectedBlock(null);
      setScrollToTopSignal((n) => n + 1);
      if (detailCloseTimerRef.current !== null) {
        window.clearTimeout(detailCloseTimerRef.current);
      }
      detailCloseTimerRef.current = window.setTimeout(() => {
        detailCloseTimerRef.current = null;
        cancelPendingDetailClose();
      }, holdMs);
      return;
    }
    setScrollToTopSignal((n) => n + 1);
  }, [
    selectedBlock,
    selectedBlockTags,
    detailChromeClosing,
    cancelPendingDetailClose,
  ]);

  const handleDetailNavigate = useCallback(
    async (direction: "prev" | "next" | "up" | "down") => {
      if (!selectedBlock) return;
      const idx = activeBlocks.findIndex((b) => b.id === selectedBlock.id);
      if (idx === -1) return;
      const cols = gridColumnCountRef.current;
      let newIdx: number;
      switch (direction) {
        case "prev":  newIdx = idx - 1; break;
        case "next":  newIdx = idx + 1; break;
        case "up":    newIdx = idx - cols; break;
        case "down":  newIdx = idx + cols; break;
      }
      if (newIdx >= 0 && newIdx < activeBlocks.length) {
        const target = activeBlocks[newIdx]!;
        openDetailBlock(target);
      }
    },
    [selectedBlock, activeBlocks, openDetailBlock],
  );

  const handleOpenRelatedNote = useCallback((slug: string) => {
    const anchor = relatedNoteSubpath(slug);
    void getBlock(baseRelatedNoteSlug(slug))
      .then((block) => {
        if (block) {
          openDetailBlock(block, anchor);
        }
      })
      .catch((error) => {
        console.error("Failed to open related note:", error);
      });
  }, [openDetailBlock]);

  // The open card's author heading: the feed of that author's cards. Opened
  // from that feed already, it only closes the card (SPEC_ELEMENT_ASSOCIATIONS.md).
  const handleOpenAuthorFeed = useCallback((author: string) => {
    const target: TabLocation = { kind: "author", author };
    if (placeKey(target) === currentPlaceKeyRef.current) {
      handleDetailCloseRef.current();
      return;
    }
    navigate(tabLocationPath(target));
  }, [navigate]);

  // ── Tag management ──────────────────────────────────────────────────────

  // A refused rename rejects: the sidebar keeps the name's field and shows
  // the reason under it (05.10.2026). What follows a rename that was taken
  // does not make it refused.
  // Set below, where the sidebar's rows are known.
  const keyboardRowRenamedRef = useRef<(fromRowKey: string, toRowKey: string) => void>(() => {});
  const handleRenameTag = useCallback(
    async (oldTag: string, newTag: string) => {
      suppressRedirectRef.current = true;
      try {
        const result = await renameChannel(oldTag, newTag);
        keyboardRowRenamedRef.current(`tag:${oldTag}`, `tag:${result.tag}`);
        try {
          await reloadAllSnapshots();
          if (window.location.pathname === `/channel/${encodeURIComponent(oldTag)}`) {
            navigate(`/channel/${encodeURIComponent(result.tag)}`);
          }
        } catch (err) {
          console.error("Failed to refresh after renaming a collection:", err);
        }
        // The name the collection took, as the backend normalized it: the
        // graph's pill carries its place over to it.
        return result.tag;
      } finally {
        suppressRedirectRef.current = false;
      }
    },
    [navigate, reloadAllSnapshots],
  );

  // `Delete collection?` closes on the press; a failure is a notice of this
  // tab (DESIGN_SYSTEM.md, «Сбой после закрытия окна», decision of
  // 11.10.2026). One backend command takes the collection's links off its
  // elements and sends its page to the Trash in one mutation, so a failure
  // changed nothing; elements it could not change are named
  // (SPEC_DEEP_AUDIT.md, Н2, Е1.3).
  const handleDeleteTagFromAll = useCallback(
    async (tag: string) => {
      setDeleteCollectionFailure(null);
      setDeleteCollectionKeptLinks(null);
      try {
        const deletion = await deleteChannel(tag);
        if (deletion.kept_links.length > 0) {
          setDeleteCollectionKeptLinks({
            label: collectionRefLabel(tag),
            slugs: deletion.kept_links,
          });
        }
        if (currentTag === tag) {
          navigate("/");
        }
      } catch (err) {
        setDeleteCollectionFailure({
          summary: DELETE_COLLECTION_NOTHING_CHANGED,
          error: errorMessage(err),
        });
      }
      await reloadAllSnapshots();
    },
    [currentTag, navigate, reloadAllSnapshots],
  );

  // ── Ordered tags: the collection pages by position ──

  // The collections of the sidebar and of every collection list: the
  // collection pages (`channels`) by position. A collection exists only as
  // its page, so a name cards link without one is no row and in no count
  // (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1, К2 and К9).
  const orderedTags = useMemo(() => {
    const tagCounts = new Map(tags.map((tc) => [tc.tag, tc.count]));
    const pages = [...channels]
      .sort((a, b) => (
        a.position - b.position
        || a.tag.localeCompare(b.tag)
      ))
      .map((ch) => ({
        tag: ch.tag,
        count: tagCounts.get(ch.tag) ?? ch.element_count,
      }));

    return applyPendingTagOrder(pages, pendingTagOrder);
  }, [tags, channels, pendingTagOrder]);

  const sidebarSearchNavigationRows = useMemo(() => (
    buildSidebarSearchNavigationRows(orderedTags, sidebarSearchQuery)
  ), [orderedTags, sidebarSearchQuery]);

  // The collections' order has one writer: a drag and ⌘⇧↑↓ alike
  // (SPEC_COLLECTION_ORDER.md, КП9). One `move_collection` at a time, in
  // order: a move made meanwhile waits in the queue, and moves of one
  // collection waiting in a row become the last of them. Each move's `after`
  // comes from the order shown at its gesture, so the backend applying them in
  // turn ends in that order. The optimistic order stays until the last move
  // has been read back, so a held key never shows a row snapping back between
  // its steps.
  const collectionMovesRef = useRef<{ writing: boolean; queue: CollectionMove[] }>({
    writing: false,
    queue: [],
  });
  const handleReorderTag = useCallback(
    async (activeTag: string, overTag: string) => {
      const gesture = collectionMove(orderedTags.map((t) => t.tag), activeTag, overTag);
      if (gesture === null) return;
      const trace = (event: StartupMilestone) => {
        if (isTauri()) void recordStartupMilestone(event).catch(() => {});
      };
      trace("tag_reorder_dropped");
      // Show the result of the gesture at once. Waiting for the write and a
      // full snapshot reload leaves the row in its old place for the whole
      // round trip, which reads as the drop snapping back and then jumping.
      setPendingTagOrder(gesture.order);
      const moves = collectionMovesRef.current;
      moves.queue = enqueueCollectionMove(moves.queue, gesture.move);
      if (moves.writing) return;
      moves.writing = true;
      try {
        let move = moves.queue.shift();
        while (move !== undefined) {
          await moveCollection(move.tag, move.after);
          trace("tag_reorder_written");
          dismissActionFailure("move-collection");
          move = moves.queue.shift();
          if (move === undefined) {
            // The order of collections changes the collection list only. Reloading
            // the feed as well rebuilt hundreds of cards right after the drop.
            await loadTaxonomySnapshotState();
            trace("tag_reorder_reloaded");
            move = moves.queue.shift();
          }
        }
        scheduleAfterNextPaint(() => trace("tag_reorder_painted"));
      } catch (err) {
        // The moves still waiting, and any made while the list is read back,
        // stand on the order the refusal left unwritten, so none is sent.
        // Dropping the optimistic order shows what the vault has, the moves
        // written before the refusal included.
        console.error("Failed to move the collection:", err);
        reportActionError("move-collection", MOVE_COLLECTION_FAILED_TITLE, err);
        await loadTaxonomySnapshotState();
        moves.queue = [];
      } finally {
        moves.writing = false;
        setPendingTagOrder(null);
      }
    },
    [loadTaxonomySnapshotState, orderedTags],
  );

  // ⌘⇧↑↓ on a row (SPEC_KEYBOARD.md, М11). A ranked list and a drag under way have no
  // manual order to step in.
  const moveSidebarRow = useCallback((rowKey: string, direction: 1 | -1): boolean => {
    const manualOrder = sidebarSearchQuery.length === 0 && activeDragTag === null;
    const target = keyboardMoveTarget(rowKey, direction, orderedTags, manualOrder);
    if (target === null) return false;
    void handleReorderTag(rowKey.slice(4), target);
    return true;
  }, [activeDragTag, handleReorderTag, orderedTags, sidebarSearchQuery]);

  const clearSidebarKeyboardNavigationFocus = useCallback(() => setSidebarKeyboardNavigationFocus(null), []);
  // The sidebar shows for the keyboard and goes after it, by the way of showing
  // it each mode has: beside the feed through the flag above, over the feed as
  // when it is opened (SPEC_NARROW_WINDOW.md, У4), which is never stored either.
  const setSidebarKeyboardVisit = useCallback((open: boolean) => {
    setSidebarOpenedForKeyboard(open);
    // At once both ways (SPEC_MOTION_LEVELS.md, УД4).
    if (open) openSidebarOverlay(true);
    else closeSidebarOverlay(true);
  }, [closeSidebarOverlay, openSidebarOverlay]);

  // Where the keyboard's focus is: a sidebar row or the page (SPEC_KEYBOARD.md,
  // «Sidebar»). It comes from the feed's left edge, from an open card with the
  // keyboard not in text (М9), and from the graph (М10).
  const sidebarKeyboardFocus = useSidebarKeyboardFocus({
    rows: sidebarSearchNavigationRows,
    currentRowKey: currentLocation.kind === "everything"
      ? SIDEBAR_ALL_ROW_KEY
      : currentLocation.kind === "collection" ? `tag:${currentLocation.tag}` : null,
    feedOnScreen: feedViewMode === "grid",
    cardOpen: selectedBlock !== null,
    sidebarShown,
    openedForKeyboard: sidebarOpenedForKeyboard,
    setOpenedForKeyboard: setSidebarKeyboardVisit,
    // The row last lit by ⌘⌥↑↓ is not lit again as this focus ends.
    onEnter: clearSidebarKeyboardNavigationFocus,
    filterQuery: sidebarSearchQuery,
    setFilterQuery: handleSidebarSearchChange,
    filterFieldRef: sidebarSearchInputRef,
    moveRow: moveSidebarRow,
  });
  const {
    moveWithRoute: moveSidebarKeyboardFocus,
    followRename: followSidebarKeyboardRename,
    reportFeed: reportFeedKeyboardFocus,
  } = sidebarKeyboardFocus;
  keyboardRowRenamedRef.current = followSidebarKeyboardRename;

  const handleTopCollectionNavigate = useCallback((tag?: string) => {
    navigate(tag ? `/channel/${encodeURIComponent(tag)}` : "/");
  }, [navigate]);

  // ── Tab — the mode of the feed ────────────────────────────────────────
  //
  // Over the feed and the graph Tab toggles Grid ↔ Graph. Inside an open
  // element, inputs, dialogs, menus and overlays Tab stays native: those
  // surfaces keep the system's focus traversal. The open element's
  // connections filter it once toggled is gone (07.10.2026), and the key it
  // swallowed there goes back to the system (SPEC_DEEP_AUDIT.md, Е6.14).
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!commandPressed("toggle-view", e)) return;
      if (
        e.defaultPrevented
        || isEditableKeyboardTarget(e.target)
        || isOverlayKeyboardTarget(e.target)
        || isDetailShortcutBlockedTarget(e.target)
        || renderedDetailBlock
      ) {
        return;
      }
      e.preventDefault();
      // An author's feed has no graph to switch to.
      if (onAuthorPlace) return;
      handleMainViewModeChange(mainViewMode === "grid" ? "graph" : "grid");
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [handleMainViewModeChange, mainViewMode, onAuthorPlace, renderedDetailBlock]);

  // ── ⌘V — paste into the feed ──────────────────────────────────────────
  //
  // Files import like drops, a bitmap becomes an image element, a lone URL a
  // link element, other text a markdown element titled by its first line. In
  // inputs, dialogs and over an open element ⌘V stays native.
  //
  // ⌘V is the Edit menu's stock Paste. A tab page is a child webview, and the
  // menu takes a ⌘ chord before such a page sees it (SPEC_EDITING.md, Л12):
  // ⌘V never reaches this page as a keydown. Paste reaches it as the `paste`
  // event, and so does the item chosen with the pointer (SPEC_KEYBOARD.md,
  // «Global»). Where the keyboard stands is the focus, not the event's
  // target: WebKit aims the event at the selection.
  useEffect(() => {
    const handler = (e: ClipboardEvent) => {
      const focused = document.activeElement;
      if (
        e.defaultPrevented
        || isEditableKeyboardTarget(e.target)
        || isEditableKeyboardTarget(focused)
        || isOverlayKeyboardTarget(focused)
        || isDetailShortcutBlockedTarget(focused)
        || renderedDetailBlock
      ) {
        return;
      }
      // Nothing on the page takes it: the feed does.
      e.preventDefault();
      // A paste during another waits its turn, and what could not be created
      // is this tab's notice (SPEC_DEEP_AUDIT.md, Е6.4).
      void (async () => {
        let payload: ClipboardPayload;
        try {
          payload = await readClipboardPayload();
        } catch (err) {
          reportActionError("create-elements", createElementsFailureTitle(1), err);
          return;
        }
        const paramsList = createParamsForClipboardPayload(payload, currentTag);
        if (paramsList.length === 0) return;
        const outcome = await createElementsInTurn(paramsList);
        if (outcome.created > 0) await reloadAllSnapshots();
      })();
    };
    window.addEventListener("paste", handler);
    return () => window.removeEventListener("paste", handler);
  }, [currentTag, reloadAllSnapshots, renderedDetailBlock]);

  // ── ⌘/ — the full command table, in Settings ──────────────────────────
  //
  // The list lives in the Shortcuts section, where it can also be changed;
  // a second copy of it as an overlay would be one more place to keep true.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!commandPressed("commands-overlay", e)) return;
      if (e.defaultPrevented || isEditableKeyboardTarget(e.target)) return;
      e.preventDefault();
      void openSettingsWindow("shortcuts");
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // ── Opt+Cmd+Up/Down — switch channels ─────────────────────────────────
  //
  // Works with a card open: the card belongs to the channel being left, so it
  // closes and the feed moves on. Detail is a full-screen viewer inside the same
  // route, not a modal that owns the keyboard — it does not even intercept the
  // arrows — so `isDetailShortcutBlockedTarget` lets it through while still
  // blocking menus, listboxes, the image preview and other dialogs.
  //
  // A collapsed sidebar takes the command away: stepping through a list nobody
  // can see moves the feed with no way to tell where it landed in the order.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!sidebarShown) return;
      if (!(e.metaKey && e.altKey)) return;
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      if (
        e.defaultPrevented
        || isEditableKeyboardTarget(e.target)
        || isDetailShortcutBlockedTarget(e.target)
      ) {
        return;
      }
      e.preventDefault();
      const idx = currentTag
        ? orderedTags.findIndex((t) => t.tag === currentTag)
        : -1;
      let targetPath: string | null = null;
      let targetRowKey: string | null = null;
      if (e.key === "ArrowUp") {
        if (idx === 0) {
          targetPath = "/";
          targetRowKey = "all";
        } else if (idx > 0) {
          const targetTag = orderedTags[idx - 1]!.tag;
          targetPath = `/channel/${encodeURIComponent(targetTag)}`;
          targetRowKey = `tag:${targetTag}`;
        }
      } else {
        if (idx === -1 && orderedTags.length > 0) {
          const targetTag = orderedTags[0]!.tag;
          targetPath = `/channel/${encodeURIComponent(targetTag)}`;
          targetRowKey = `tag:${targetTag}`;
        } else if (idx >= 0 && idx < orderedTags.length - 1) {
          const targetTag = orderedTags[idx + 1]!.tag;
          targetPath = `/channel/${encodeURIComponent(targetTag)}`;
          targetRowKey = `tag:${targetTag}`;
        }
      }
      if (!targetPath || !targetRowKey) return;
      // The card's window closes as the route lands, the new feed under it
      // (SPEC_ELEMENT_PEEK.md, О11).
      if (selectedBlock && detailViewRef.current !== "peek") handleDetailClose({ byKey: true });
      if (!moveSidebarKeyboardFocus(targetRowKey)) {
        setSidebarKeyboardNavigationFocus((current) => ({
          rowKey: targetRowKey,
          sequence: (current?.sequence ?? 0) + 1,
        }));
      }
      // The list scrolls to the row at once (SPEC_MOTION_LEVELS.md, С10).
      navigate(targetPath, { state: MOVED_BY_KEY_STATE });
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [
    currentTag,
    orderedTags,
    moveSidebarKeyboardFocus,
    navigate,
    selectedBlock,
    sidebarShown,
    handleDetailClose,
  ]);


  // ── Channel management ─────────────────────────────────────────────────

  /// Connect cards to a collection or disconnect them: one card through its
  /// own command, several through one command that changes all of them or
  /// none (SPEC_DEEP_AUDIT.md, Е6.1). A failure is a notice of this tab,
  /// whose menu has closed by then (Н11, Е6.3); the answer says whether the
  /// change was made, so a picker can take back what it showed at once.
  const applyMembership = useCallback(
    async (slugs: string[], tag: string, connected: boolean): Promise<boolean> => {
      const uniqueSlugs = uniqueDragSlugs(slugs);
      const [only] = uniqueSlugs;
      if (only === undefined) return true;
      try {
        if (uniqueSlugs.length > 1) {
          await setBlocksMembership(uniqueSlugs, tag, connected);
        } else if (connected) {
          await addTag(only, tag);
        } else {
          await removeTag(only, tag);
        }
      } catch (err) {
        reportActionFailure({
          kind: "membership",
          title: membershipFailureTitle(connected, uniqueSlugs.length),
          summary: NOTHING_CHANGED,
          messages: [errorMessage(err)],
        });
        return false;
      }
      dismissActionFailure("membership");
      const openSlug = selectedBlockRef.current?.slug;
      if (openSlug !== undefined && uniqueSlugs.includes(openSlug)) {
        const nextTags = (current: string[]) => (
          connected
            ? (current.includes(tag) ? current : [...current, tag])
            : current.filter((item) => item !== tag)
        );
        setSelectedBlockTags(nextTags);
        setSelectedBlock((current) => (
          current && uniqueSlugs.includes(current.slug) && "tags" in current
            ? { ...current, tags: nextTags(current.tags) }
            : current
        ));
      }
      return true;
    },
    [],
  );

  const attachBlocksToTag = useCallback(
    (slugs: string[], tag: string) => applyMembership(slugs, tag, true),
    [applyMembership],
  );

  // ── Creating a collection: one way for every place (SPEC_DEEP_AUDIT.md,
  // Е6.2). The sidebar's row, the window of the closed sidebar and of the
  // collection switcher, Enter in the filter, `Create collection` in a card's
  // or the selection's picker, and a new card from dragged media or text all
  // make it here: the name checked by `check_collection_name` where it is
  // typed, the page written first in the manual order by the backend (one
  // write of that page, no reorder of the rest), what the collection takes at
  // once put in it, and the feed staying where it was.

  /// The one check of a new collection's name (`check_collection_name`).
  const checkNewCollectionName = useCallback(
    (name: string) => checkCollectionName(null, name),
    [],
  );

  /// Make the collection `name` and put `contents` in it. A refused name
  /// rejects before anything is written, and the place where the name was
  /// typed shows why (05.10.2026); what follows a creation that was taken
  /// does not make it refused: its own failure is a notice of this tab.
  const fillCollection = useCallback(
    async (channel: ChannelDto, contents: PendingCreateChannelDrop | null): Promise<ChannelDto> => {
      dismissActionFailure("create-collection");
      if (contents?.type === "block" || contents?.type === "blocks") {
        await attachBlocksToTag(
          contents.type === "block" ? [contents.slug] : contents.slugs,
          channel.tag,
        );
      } else if (contents?.type === "media_asset") {
        try {
          const block = await createMediaAssetCard({
            source_slug: contents.payload.asset.source_slug,
            media_ref: contents.payload.asset.media_ref,
            target_tag: channel.tag,
          });
          invalidateRoutesForTags(block.tags);
        } catch (err) {
          reportActionFailure({
            kind: "create-elements",
            title: createElementsFailureTitle(1),
            messages: [mediaAssetErrorMessage(err)],
          });
        }
      } else if (contents?.type === "text_selection") {
        const payload = contents.payload;
        try {
          const block = await extractTextSelection({
            source_slug: payload.sourceSlug,
            target_tag: channel.tag,
            selected_text: payload.selectedText,
            first_markdown_block_start: payload.firstBlockStart,
            first_markdown_block_end: payload.firstBlockEnd,
            source_body_hash: payload.sourceBodyHash,
            source_range: payload.sourceRange ?? null,
          });
          invalidateRoutesForTags(block.tags);
        } catch (err) {
          setSelectionCardError(err instanceof Error ? err.message : "Could not create an element from this selection.");
        }
      }
      await reloadAllSnapshots();
      return channel;
    },
    [attachBlocksToTag, invalidateRoutesForTags, reloadAllSnapshots],
  );
  const createCollection = useCallback(
    async (name: string, contents: PendingCreateChannelDrop | null): Promise<ChannelDto> => (
      fillCollection(await createChannel(name), contents)
    ),
    [fillCollection],
  );

  /// A collection with no name typed, the first free untitled one, holding
  /// `contents` (decisions of 16.11.2026: `+` with an empty filter, a card
  /// dropped on the filter). Nothing names it, so a failure is a notice.
  const createUntitledCollection = useCallback(
    async (contents: PendingCreateChannelDrop | null): Promise<ChannelDto | null> => {
      try {
        return await fillCollection(await createUntitledChannel(), contents);
      } catch (err) {
        reportActionError("create-collection", CREATE_COLLECTION_FAILED_TITLE, err, NOTHING_CHANGED);
        await reloadAllSnapshots();
        return null;
      }
    },
    [fillCollection, reloadAllSnapshots],
  );

  /// A creation whose place for the name is gone by the time it is refused:
  /// a picker's row, which the press cleared. Its failure is a notice.
  const createCollectionReporting = useCallback(
    async (name: string, contents: PendingCreateChannelDrop | null): Promise<ChannelDto | null> => {
      try {
        return await createCollection(name, contents);
      } catch (err) {
        reportActionError("create-collection", CREATE_COLLECTION_FAILED_TITLE, err, NOTHING_CHANGED);
        // What a picker showed at once for the name goes back to the files.
        await reloadAllSnapshots();
        return null;
      }
    },
    [createCollection, reloadAllSnapshots],
  );

  // The sidebar's creation row, where a refused name is typed again: a
  // refusal rejects, so the row keeps its field with the reason.
  const handleSidebarCreateCollection = useCallback(
    async (name: string) => {
      await createCollection(name, null);
    },
    [createCollection],
  );

  const handleSetCreatingChannel = useCallback((creating: boolean) => {
    if (creating) setCreateRowByKey(false);
    setIsCreatingChannel(creating);
  }, []);

  /// `+` and ⇧⌘N make a collection at once (decisions of 16.11.2026): with
  /// the name typed in the filter, or, with none typed, the first free
  /// untitled one. A typed name that is refused opens the creation row with
  /// it, where the reason stands under the name, as Enter in the filter does
  /// (DESIGN_SYSTEM.md, «Создание коллекции»). `byKey`: ⇧⌘N, whose row then
  /// stands at once (SPEC_MOTION_LEVELS.md, С8).
  const beginCreateCollection = useCallback((byKey = false) => {
    const typed = sidebarSearchQuery.trim();
    if (!typed) {
      void createUntitledCollection(null);
      return;
    }
    void checkNewCollectionName(typed).then((refusal) => {
      // The row stands in the shown sidebar; with the sidebar closed the
      // refusal is a notice of the tab.
      if (refusal !== null && sidebarShown) {
        setCreateRowByKey(byKey);
        setIsCreatingChannel(true);
        return;
      }
      if (refusal === null) handleClearSidebarSearch();
      void createCollectionReporting(typed, null);
    });
  }, [checkNewCollectionName, createCollectionReporting, createUntitledCollection, handleClearSidebarSearch, sidebarSearchQuery, sidebarShown]);

  const activateSidebarSearchNavigationRow = useCallback((rowKey: string | null) => {
    if (!rowKey) return;
    const route = sidebarRowKeyToRoute(rowKey);
    if (!route) return;
    // A key's move: the list's scroll and the closing stand at once
    // (SPEC_MOTION_LEVELS.md, С2, С10).
    navigate(route, { state: MOVED_BY_KEY_STATE });
    // Enter in the filter goes to the collection like a click on its row:
    // the sidebar over the feed closes after the move (У6, У11). Shown for the
    // keyboard, it goes only as the focus leaves it (SPEC_KEYBOARD.md, М8).
    if (!sidebarOpenedForKeyboard) closeSidebarOverlay(true);
  }, [closeSidebarOverlay, navigate, sidebarOpenedForKeyboard]);

  // A row or a card opened from the sidebar over the feed closes it after
  // the move (SPEC_NARROW_WINDOW.md, У6); beside the feed closing is a no-op.
  // ⌘-click, the row's menu, renaming and a new collection never reach here.
  // The card's window closes as the route lands, the new feed under it
  // (SPEC_ELEMENT_PEEK.md, О11). Shown for the keyboard, it goes only as the focus
  // leaves it (SPEC_KEYBOARD.md, М8).
  const handleSidebarNavClick = useCallback(() => {
    if (detailViewRef.current !== "peek") handleDetailClose();
    if (!sidebarOpenedForKeyboard) closeSidebarOverlay();
  }, [closeSidebarOverlay, handleDetailClose, sidebarOpenedForKeyboard]);
  // The row of the place the feed stands on, pressed over an open card: no
  // move, the card closes as by its ×.
  const handleSidebarCardClose = useCallback(() => {
    handleDetailClose();
    closeSidebarOverlay();
  }, [closeSidebarOverlay, handleDetailClose]);
  const handleSidebarSameClick = useCallback(() => {
    handleScrollToTop();
    // Shown for the keyboard, it goes only as the focus leaves it (SPEC_KEYBOARD.md, М8).
    if (!sidebarOpenedForKeyboard) closeSidebarOverlay();
  }, [closeSidebarOverlay, handleScrollToTop, sidebarOpenedForKeyboard]);
  const handleSidebarOpenBlock = useCallback((block: IndexedElement) => {
    openDetailBlock(block);
    closeSidebarOverlay();
  }, [closeSidebarOverlay, openDetailBlock]);

  const handleSidebarSearchKeyDown = useCallback((event: ReactKeyboardEvent<HTMLInputElement>) => {
    // A key composing text is the input method's: its Enter confirms the composition
    // and must not act on a half-written name. WebKit ends the composition before this
    // keydown, so only the key code 229 tells there.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      // Came from a row: everything returns to where it stood before the typing
      // (SPEC_KEYBOARD.md, «Ввод текста в меню»).
      if (sidebarKeyboardFocus.fieldEscape()) {
        event.stopPropagation();
        return;
      }
      if (sidebarSearchHasValue) {
        handleClearSidebarSearch();
        return;
      }
      sidebarSearchInputRef.current?.blur();
      return;
    }

    // ArrowDown takes the focus to the rows. ArrowUp has nowhere to go from here, or
    // a held key would run in a circle.
    const bare = !event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey;
    if (bare && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "ArrowDown") sidebarKeyboardFocus.fieldDown();
      return;
    }

    if (event.key !== "Enter") return;
    // Enter acts on the typed name. A collection already called that opens;
    // otherwise one is made with it, empty, and the filter clears so the list
    // shows it on top. An open card stays out of both: its connections change
    // on a row.
    const name = sidebarSearchQuery.trim();
    if (!name) return;
    event.preventDefault();
    event.stopPropagation();
    const lowered = name.toLowerCase();
    const existing = orderedTags.find(
      (tc) => tc.tag.toLowerCase() === lowered || collectionRefLabel(tc.tag).toLowerCase() === lowered,
    );
    if (existing) {
      activateSidebarSearchNavigationRow(`tag:${existing.tag}`);
      return;
    }
    // The one check first: a refused name opens the creation row with it,
    // where the reason stands under the name, as for any name typed there.
    // Enter opened it, so it stands at once on every level, as ⇧⌘N's row
    // (SPEC_MOTION_LEVELS.md, С8, УД4, п. 8; user's decision of 12.11.2026).
    void checkNewCollectionName(name).then((refusal) => {
      if (refusal !== null) {
        setCreateRowByKey(true);
        setIsCreatingChannel(true);
        return;
      }
      handleClearSidebarSearch();
      void createCollectionReporting(name, null);
    });
  }, [
    activateSidebarSearchNavigationRow,
    checkNewCollectionName,
    createCollectionReporting,
    handleClearSidebarSearch,
    orderedTags,
    sidebarKeyboardFocus,
    sidebarSearchHasValue,
    sidebarSearchQuery,
  ]);

  // ── Card drag-to-tag (dnd-kit) ──────────────────────────────────────────

  const handleCardDrop = useCallback(
    async (slug: string, tag: string) => {
      await attachBlocksToTag([slug], tag);
      await reloadAllSnapshots();
    },
    [attachBlocksToTag, reloadAllSnapshots],
  );

  /// A card dropped on the open collection's feed or graph joins it as on its
  /// sidebar row; one already in it stays as it is, and no command runs
  /// (SPEC_FRONTEND.md, «Бросок миниатюры в открытую коллекцию»).
  const handleCardDropOnOpenCollection = useCallback(
    async (slug: string, tag: string) => {
      let card: IndexedElement | null;
      try {
        card = await getBlock(slug);
      } catch (err) {
        // The drop connected nothing: the tab says so (SPEC_DEEP_AUDIT.md,
        // Н11, Е6.3).
        reportActionFailure({
          kind: "membership",
          title: membershipFailureTitle(true, 1),
          summary: NOTHING_CHANGED,
          messages: [errorMessage(err)],
        });
        return;
      }
      if (!card || card.tags.includes(tag)) return;
      await handleCardDrop(slug, tag);
    },
    [handleCardDrop],
  );

  const handleCardsDrop = useCallback(
    async (slugs: string[], tag: string) => {
      await attachBlocksToTag(slugs, tag);
      await reloadAllSnapshots();
    },
    [attachBlocksToTag, reloadAllSnapshots],
  );

  attachRemoteRef.current = (slugs, tag) => {
    if (slugs.length > 1) void handleCardsDrop(slugs, tag);
    else if (slugs[0]) void handleCardDrop(slugs[0], tag);
  };
  foundRemoteRef.current = (slugs) => {
    const [first] = slugs;
    if (first === undefined) return;
    void createUntitledCollection(slugs.length > 1 ? { type: "blocks", slugs } : { type: "block", slug: first });
  };
  // Each card as its own feed takes one: a card already in the collection
  // stays as it is (SPEC_FRONTEND.md, «Бросок миниатюры в открытую коллекцию»).
  attachRemoteToOpenRef.current = (slugs, tag) => {
    for (const slug of slugs) void handleCardDropOnOpenCollection(slug, tag);
  };

  const handleMediaAssetDrop = useCallback(
    async (payload: MediaAssetDragPayload, tag: string) => {
      try {
        await createMediaAssetCard({
          source_slug: payload.asset.source_slug,
          media_ref: payload.asset.media_ref,
          target_tag: tag,
        });
      } catch (err) {
        // The drop made no element: the tab says so (Н11).
        reportActionFailure({
          kind: "create-elements",
          title: createElementsFailureTitle(1),
          messages: [mediaAssetErrorMessage(err)],
        });
        // The collection's page went (deleted outside Mine): the lists read
        // again and it leaves them, as after any refused connect (К7).
        if (isCollectionNotFound(err)) await reloadAllSnapshots();
        return;
      }
      await reloadAllSnapshots();
    },
    [reloadAllSnapshots],
  );

  const handleMediaAssetCreateCard = useCallback(
    async (asset: MediaAssetRef, tag: string) => {
      try {
        await createMediaAssetCard({
          source_slug: asset.source_slug,
          media_ref: asset.media_ref,
          target_tag: tag,
        });
      } catch (err) {
        if (isCollectionNotFound(err)) await reloadAllSnapshots();
        throw err;
      }
      await reloadAllSnapshots();
    },
    [reloadAllSnapshots],
  );

  // The new card's own failure stays in its menu, which waits for it.
  const handleMediaAssetCreateChannelAndCard = useCallback(
    async (asset: MediaAssetRef, tag: string) => {
      const channel = await createCollection(tag, null);
      await handleMediaAssetCreateCard(asset, channel.tag);
    },
    [createCollection, handleMediaAssetCreateCard],
  );

  const handleMediaAssetRename = useCallback(
    async (asset: MediaAssetRef, newStem: string) => {
      await renameMediaAsset({
        media_ref: asset.media_ref,
        new_stem: newStem,
      });
      await reloadAllSnapshots();
    },
    [reloadAllSnapshots],
  );

  const handleMediaAssetDelete = useCallback(
    async (asset: MediaAssetRef) => {
      await deleteMediaAsset(asset.media_ref);
      await reloadAllSnapshots();
    },
    [reloadAllSnapshots],
  );

  const handleSourceVideoDelete = useCallback(
    async (slug: string) => {
      await deleteSourceVideo(slug);
      await reloadAllSnapshots();
    },
    [reloadAllSnapshots],
  );

  // The shell already wrote the file and the card; the views only reload.
  const handleSourceVideoDownloaded = useCallback(async () => {
    invalidateRouteSnapshots();
    scheduleRefresh({
      grid: true,
      taxonomy: true,
      previews: true,
    }, 0, { force: true });
    window.dispatchEvent(new Event("vault-refreshed"));
  }, [invalidateRouteSnapshots, scheduleRefresh]);

  const handleMediaAssetRemoveFromCard = useCallback(
    async (asset: MediaAssetRef) => {
      await removeMediaAssetFromCard({
        media_ref: asset.media_ref,
        source_slug: asset.source_slug,
        reference_kind: asset.reference_kind,
        occurrence_index: asset.occurrence_index ?? null,
      });
      await reloadAllSnapshots();
    },
    [reloadAllSnapshots],
  );

  const handleTextSelectionDrop = useCallback(
    async (payload: MineTextSelectionDragPayload, tag: string) => {
      try {
        await extractTextSelection({
          source_slug: payload.sourceSlug,
          target_tag: tag,
          selected_text: payload.selectedText,
          first_markdown_block_start: payload.firstBlockStart,
          first_markdown_block_end: payload.firstBlockEnd,
          source_body_hash: payload.sourceBodyHash,
          source_range: payload.sourceRange ?? null,
        });
      } catch (err) {
        console.error("Failed to extract text selection:", err);
        // The collection's page went: the lists read again (К7).
        if (isCollectionNotFound(err)) await reloadAllSnapshots();
        throw err;
      }
      await reloadAllSnapshots();
    },
    [reloadAllSnapshots],
  );

  const handleTextSelectionCreateChannelAndCard = useCallback(
    async (payload: MineTextSelectionDragPayload, tag: string) => {
      const channel = await createCollection(tag, null);
      await handleTextSelectionDrop(payload, channel.tag);
    },
    [createCollection, handleTextSelectionDrop],
  );

  const handleTextSelectionDelete = useCallback(
    async (payload: MineTextSelectionDragPayload) => {
      try {
        const block = await deleteTextSelection({
          source_slug: payload.sourceSlug,
          selected_text: payload.selectedText,
          first_markdown_block_start: payload.firstBlockStart,
          first_markdown_block_end: payload.firstBlockEnd,
          source_body_hash: payload.sourceBodyHash,
        });
        setSelectedBlock((current) => (
          current?.slug === block.slug ? block : current
        ));
        setSelectedBlockTags(block.tags);
      } catch (err) {
        console.error("Failed to delete text selection:", err);
        throw err;
      }
      await reloadAllSnapshots();
    },
    [reloadAllSnapshots],
  );

  /// Ends the card part of a drag; a card read still on its way draws nothing.
  const clearBlockDrag = useCallback(() => {
    blockDragSequenceRef.current += 1;
    setActiveDragBlocks([]);
    setBlockDragActive(false);
  }, []);

  const handleDndStart = useCallback(
    (event: DragStartEvent) => {
      const id = String(event.active.id);
      const data = event.active.data.current as ({
        type?: string;
        slug?: string;
        block?: LightElement;
      } & Partial<BlockDragData> & Partial<MediaAssetDragPayload> & Partial<MineTextSelectionDragPayload>) | undefined;
      if (data?.type === "media_asset") {
        setActiveDragMediaAsset({
          src: data.imageSrc ?? "",
        });
        clearBlockDrag();
        setActiveDragTag(null);
        setActiveDragTextSelection(null);
        setOverlayDressing("point");
        return;
      }
      const textSelectionPayload = data?.type === "text_selection"
        ? data as MineTextSelectionDragPayload
        : id.startsWith("text-selection:")
          ? getActiveMineTextSelectionDragPayload()
          : null;
      if (textSelectionPayload) {
        setActiveDragTextSelection({
          selectedText: textSelectionPayload.selectedText,
        });
        clearBlockDrag();
        setActiveDragTag(null);
        setActiveDragMediaAsset(null);
        setOverlayDressing("point");
        return;
      }
      if (id.startsWith("tag:")) {
        setActiveDragTag(id.slice(4));
        clearBlockDrag();
        setActiveDragMediaAsset(null);
        setActiveDragTextSelection(null);
        setOverlayDressing("row");
      } else {
        if (data?.type === "block") {
          data.clearSelectionOnDragStart?.();
        }
        const sequence = blockDragSequenceRef.current + 1;
        blockDragSequenceRef.current = sequence;
        setBlockDragSlug(data?.type === "block" && data.slug ? data.slug : id);
        setBlockDragSlugs(resolveBlockDragSlugs(id, data));
        setBlockDragNumber(sequence);
        setBlockDragFromThumbnail(isSidebarThumbnailDragId(id));
        const dragBlocks = resolveBlockDragBlocks(id, data, blocks);
        setActiveDragBlocks(dragBlocks);
        setBlockDragActive(true);
        setActiveDragTag(null);
        setActiveDragMediaAsset(null);
        setActiveDragTextSelection(null);
        setOverlayDressing("point");
        // A sidebar thumbnail carries only its slug. Its card is the feed's
        // when the feed holds it; otherwise it is read now, and the overlay
        // shows it once it lands, unless the drag is over by then
        // (SPEC_FRONTEND.md, «Перетаскивание миниатюры»).
        const slug = data?.type === "block" ? data.slug : undefined;
        if (dragBlocks.length === 0 && slug) {
          void getBlock(slug)
            .then((block) => {
              if (!block || blockDragSequenceRef.current !== sequence) return;
              setActiveDragBlocks([lightBlockFromIndexed(block)]);
            })
            .catch((error: unknown) => {
              console.error("Failed to read the dragged card:", error);
            });
        }
      }
    },
    [blocks, clearBlockDrag],
  );

  const handleDndEnd = useCallback(
    (event: DragEndEvent) => {
      // Let go outside this page, over a bar, another window or none: the
      // backend took the drop, whatever the card is over in this page
      // (В86; SPEC_OUTSIDE_WINDOW.md, ПК4).
      const releasedOutside = cardDrag.releasedOutside();
      clearBlockDrag();
      setActiveDragTag(null);
      setActiveDragMediaAsset(null);
      setActiveDragTextSelection(null);
      const { active, over } = event;
      if (releasedOutside) return;
      if (!over) {
        clearActiveMineTextSelectionDragPayload();
        return;
      }

      const activeId = String(active.id);
      const overId = String(over.id);
      const activeData = active.data.current as ({
        type?: string;
        slug?: string;
      } & Partial<BlockDragData> & Partial<MediaAssetDragPayload> & Partial<MineTextSelectionDragPayload>) | undefined;
      if (activeData?.type === "media_asset") {
        if (overId === SIDEBAR_SEARCH_DROP_ID) {
          void createUntitledCollection({
            type: "media_asset",
            payload: activeData as MediaAssetDragPayload,
          });
          return;
        }
        if (overId.startsWith("tag:")) {
          void handleMediaAssetDrop(activeData as MediaAssetDragPayload, overId.slice(4));
        }
        return;
      }
      const textSelectionPayload = activeData?.type === "text_selection"
        ? activeData as MineTextSelectionDragPayload
        : activeId.startsWith("text-selection:")
          ? getActiveMineTextSelectionDragPayload()
          : null;
      if (textSelectionPayload) {
        if (overId === SIDEBAR_SEARCH_DROP_ID) {
          void createUntitledCollection({
            type: "text_selection",
            payload: textSelectionPayload,
          });
          clearActiveMineTextSelectionDragPayload();
          return;
        }
        if (overId.startsWith("tag:")) {
          void handleTextSelectionDrop(textSelectionPayload, overId.slice(4)).catch((error) => {
            setSelectionCardError(error instanceof Error ? error.message : "Could not create an element from this selection.");
          });
        }
        clearActiveMineTextSelectionDragPayload();
        return;
      }
      const activeIsTag = activeId.startsWith("tag:");
      const activeSlug = activeData?.type === "block" && activeData.slug
        ? activeData.slug
        : activeId;
      const activeSlugs = !activeIsTag
        ? resolveBlockDragSlugs(activeId, activeData)
        : [];

      // Tag reorder in sidebar
      if (activeIsTag && overId.startsWith("tag:")) {
        handleReorderTag(activeId.slice(4), overId.slice(4));
        return;
      }

      // A card dropped on the sidebar's filter founds an untitled collection
      // with it (decision of 16.11.2026: the one way to make a collection by
      // a drag).
      if (!activeIsTag && overId === SIDEBAR_SEARCH_DROP_ID) {
        void createUntitledCollection(
          activeSlugs.length > 1
            ? { type: "blocks", slugs: activeSlugs }
            : { type: "block", slug: activeSlug },
        );
        return;
      }

      // Card from a sidebar thumbnail dropped on the open collection's feed
      // or graph; the target takes no other drag.
      const openCollectionTag = openCollectionDropTag(overId);
      if (!activeIsTag && openCollectionTag !== null) {
        // Taken from this collection's own row: it is there.
        if (activeData?.type === "block" && activeData.sourceTag === openCollectionTag) return;
        void handleCardDropOnOpenCollection(activeSlug, openCollectionTag);
        return;
      }

      // Card dropped on tag
      if (!activeIsTag && overId.startsWith("tag:")) {
        // Back on the collection whose row it was taken from: it is there.
        if (isDropOnSourceCollection(activeData, overId)) return;
        if (activeSlugs.length > 1) {
          handleCardsDrop(activeSlugs, overId.slice(4));
        } else {
          handleCardDrop(activeSlug, overId.slice(4));
        }
      }
    },
    [
      createUntitledCollection,
      clearBlockDrag,
      handleCardDrop,
      handleCardDropOnOpenCollection,
      handleCardsDrop,
      handleMediaAssetDrop,
      handleReorderTag,
      handleTextSelectionDrop,
      cardDrag,
    ],
  );

  const handleDndCancel = useCallback(() => {
    clearBlockDrag();
    setActiveDragTag(null);
    setActiveDragMediaAsset(null);
    setActiveDragTextSelection(null);
    clearActiveMineTextSelectionDragPayload();
  }, [clearBlockDrag]);

  useStaleDragRecovery(
    blockDragActive
      || activeDragTag !== null
      || activeDragMediaAsset !== null
      || activeDragTextSelection !== null,
    handleDndCancel,
  );

  // ── Card tag management (context menu) ───────────────────────────────────

  // One card's Connect or Disconnect. The answer says whether it was made:
  // a picker takes back the state it showed at once (Е6.3).
  const handleToggleTag = useCallback(
    async (slug: string, tag: string, hasTag: boolean): Promise<boolean> => {
      const applied = await applyMembership([slug], tag, !hasTag);
      await reloadAllSnapshots();
      return applied;
    },
    [applyMembership, reloadAllSnapshots],
  );

  // `Create collection` in a card's collection picker makes the collection's
  // page first, then connects the card to the collection that page is: a
  // collection exists only as its page, and a connect to a name without one
  // is refused (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К5 and К7).
  const handleCreateTagFromMenu = useCallback(
    async (requested: string, blockSlug: string) => {
      await createCollectionReporting(requested, { type: "block", slug: blockSlug });
    },
    [createCollectionReporting],
  );

  const handleLoadBlockTags = useCallback(async (slugs: string[]) => {
    const entries = await Promise.all(
      slugs.map(async (slug) => {
        const block = await getBlock(slug);
        return [slug, block?.tags ?? []] as const;
      }),
    );
    return new Map(entries);
  }, []);

  // The group selection's Connect and Disconnect: one command for all the
  // selected cards (Е6.1). The answer says whether it was made, so the
  // selection is cleared only after a Disconnect that was.
  const handleBatchSetTag = useCallback(
    async (slugs: string[], tag: string, connected: boolean): Promise<boolean> => {
      if (slugs.length === 0) return true;
      try {
        return await applyMembership(slugs, tag, connected);
      } finally {
        dropCachedRoutes();
        // The cards the command named are read at once; the collections and
        // the sidebar previews wait for more of a run of presses.
        void readFeedAfterOwnChange();
        scheduleRefresh({ taxonomy: true, previews: true }, BATCH_TAG_REFRESH_DELAY_MS);
      }
    },
    [applyMembership, dropCachedRoutes, readFeedAfterOwnChange, scheduleRefresh],
  );

  // The group selection's `Create collection`: the page first, then the
  // selected cards join the collection it is (К5 and К7).
  const handleCreateTagFromBatchMenu = useCallback(
    async (requested: string, slugs: string[]) => {
      await createCollectionReporting(requested, { type: "blocks", slugs });
    },
    [createCollectionReporting],
  );

  // The group delete window (SPEC_GROUP_SELECTION.md, «Batch Delete»): one
  // batch, its media checked against the notes on disk. A failure rejects,
  // and the window, still open, shows it.
  const handleDeleteSelectedBlocks = useCallback<DeleteSelectionAction>(
    async (slugs, deleteUnusedMedia, offeredMedia) => {
      if (slugs.length === 0) return;
      // A new deletion hides the last one's notices.
      setDeleteKeptMedia(null);
      setDeleteBlockError(null);
      try {
        // Exactly the files the window offered go (SPEC_DEEP_AUDIT.md, Е1.12).
        const outcome = await deleteBlocks(
          slugs,
          deleteUnusedMedia,
          offeredMedia.map((media) => media.path),
        );
        // The open card closes when it went with the selection.
        if (selectedBlockRef.current && slugs.includes(selectedBlockRef.current.slug)) {
          setSelectedBlock(null);
          setSelectedBlockAnchor(null);
        }
        // A file the window offered that a note outside the selection uses
        // after all stayed, and the reader hears of it (11.10.2026).
        const kept = keptOfferedMedia(offeredMedia, outcome.kept_media);
        if (kept.length > 0) setDeleteKeptMedia(kept);
      } finally {
        await reloadAllSnapshots();
      }
    },
    [reloadAllSnapshots],
  );

  const handlePrepareDeleteSelectedBlocks = useCallback(
    (slugs: string[]): Promise<DeleteElementsPlan> => prepareDeleteBlocks(slugs),
    [],
  );

  const handleMergeSelectedBlocks = useCallback(
    async (orderedSlugs: string[]) => {
      if (orderedSlugs.length < 2) return;
      // The measurement of this merge, from the press on Merge to the feed
      // drawn again: one line in Mine.log (SPEC_ELEMENT_MERGE.md, «Замер
      // слияния»). It changes nothing the merge does or waits for.
      const pressed = performance.now();
      let timing: MergeTiming | null = null;
      let answered = pressed;
      setSelectedBlock(null);
      setSelectedBlockAnchor(null);
      try {
        timing = (await mergeBlocks(orderedSlugs)).timing;
      } catch (err) {
        console.error("Failed to merge selected blocks:", err);
        throw err;
      } finally {
        answered = performance.now();
        await reloadAllSnapshots();
        const read = performance.now();
        const backend = timing;
        requestAnimationFrame(() => {
          const drawn = performance.now();
          logMergeTiming(
            backend,
            {
              commandMs: answered - pressed,
              reloadMs: read - answered,
              paintMs: drawn - read,
              totalMs: drawn - pressed,
            },
            orderedSlugs.length,
          );
        });
      }
    },
    [reloadAllSnapshots],
  );

  const requestDeleteBlock = useCallback((slug: string) => {
    // The last window's plan goes in the same render, so the new window
    // never shows it while its own is read.
    setDeletePlan(null);
    setDeletePlanError(null);
    setDeleteKeptMedia(null);
    setDeleteBlockError(null);
    setDeleteTargetSlug(slug);
  }, []);

  const closeDeleteDialog = useCallback(() => {
    setDeleteTargetSlug(null);
  }, []);

  const performDeleteBlock = useCallback(
    async (slug: string, deleteUnusedMedia: boolean, offeredMedia: DeleteElementMedia[]) => {
      // The open card closes when it is the one deleted. A card deleted from
      // a row over it (a related note, a search result) leaves it open.
      if (selectedBlockRef.current?.slug === slug) {
        setSelectedBlock(null);
        setSelectedBlockAnchor(null);
      }
      // Optimistic notice for overlay-owned result sets (search): the row
      // disappears immediately; the later "vault-refreshed" confirms the
      // truth (and self-heals the list if the delete failed).
      window.dispatchEvent(new CustomEvent("block-deleted", { detail: { slug } }));
      try {
        // Exactly the files the window offered go (SPEC_DEEP_AUDIT.md, Е1.12).
        const outcome = await deleteBlock(
          slug,
          deleteUnusedMedia,
          offeredMedia.map((media) => media.path),
        );
        // The window's plan came from the index; the deletion checked the
        // notes on disk. A file the window offered that a note uses after
        // all stayed, and the reader hears of it (11.10.2026).
        const kept = keptOfferedMedia(offeredMedia, outcome.kept_media);
        if (kept.length > 0) setDeleteKeptMedia(kept);
      } catch (err) {
        // The window closed on the press, so the failure is a notice of this
        // tab (DESIGN_SYSTEM.md, «Сбой после закрытия окна»). The reload
        // below brings the element back to the feed and the search.
        setDeleteBlockError(errorMessage(err));
      }
      await reloadAllSnapshots();
    },
    [reloadAllSnapshots],
  );

  const confirmDeleteBlock = useCallback(
    (deleteUnusedMedia: boolean) => {
      if (!deleteTargetSlug || !deletePlan || deletePlanError) return;
      const slug = deleteTargetSlug;
      closeDeleteDialog();
      void performDeleteBlock(slug, deleteUnusedMedia, deleteUnusedMedia ? deletePlan.unused_media : []);
    },
    [closeDeleteDialog, deletePlan, deletePlanError, deleteTargetSlug, performDeleteBlock],
  );

  const handleRenameBlock = useCallback(
    async (block: LightElement | IndexedElement, newStem: string) => {
      const result = await renameBlockFile(block.slug, newStem);
      // The editor's session of the note follows it before the open card
      // does (SPEC_EDITING.md, Л4.8).
      followNoteRename(result.old_slug, result.new_slug);
      await reloadAllSnapshots();
      const refreshed = await getBlock(result.new_slug);
      if (refreshed) {
        setSelectedBlock((current) => {
          if (!current || current.slug !== block.slug) {
            return current;
          }
          return refreshed;
        });
      } else {
        setSelectedBlock((current) => {
          if (!current || current.slug !== block.slug) {
            return current;
          }
          return {
            ...current,
            slug: result.new_slug,
          };
        });
      }
    },
    [reloadAllSnapshots],
  );

  const handleCheckFileName = useCallback(
    (block: LightElement | IndexedElement, newStem: string) => checkBlockRename(block.slug, newStem),
    [],
  );

  if (!vaultReady && !loadError) {
    return (
      // Under the tab bar, whose own separator is this page's top line (В43).
      <ChromeShell topEdge={!tabPage}>
        <ChromeRow as="header" separator="bottom"
          data-tauri-drag-region
          className={topChromeSurfaceClass}
        >
          {/* No traffic-light reserve: the window's buttons live in the tab
              bar above this page (SPEC_TABS.md, В43). */}
          <div data-tauri-drag-region className="flex flex-1 items-center px-3" />
          {/* A tab's settings menu lives in its window's tab bar (В43). */}
          {!tabPage && <AppSettingsMenu onSelectSection={handleOpenSettings} />}
        </ChromeRow>
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <p className="text-sm text-muted-foreground">Opening space…</p>
        </div>
      </ChromeShell>
    );
  }

  // An error takes the feed's place only when the feed has nothing to show:
  // with this route's cards on screen it is a notice over them and the cards
  // stay (SPEC_AUDIT_FIXES.md, Д2.2). A space that did not open has nothing
  // of its own to show, whatever an earlier space left in memory.
  const feedShowsCards = gridRouteSnapshotReady && activeBlocks.length > 0;
  const feedErrors = [
    { key: "indexing", title: "Indexing failed", message: indexingError, notice: indexingNotice },
    { key: "feed", title: "Could not read the feed", message: gridLoadError, notice: gridLoadNotice },
    { key: "collections", title: "Could not read collections", message: taxonomyLoadError, notice: taxonomyLoadNotice },
  ].flatMap(({ message, ...source }) => (message === null ? [] : [{ ...source, message }]));
  const blockingError = openError ?? (feedShowsCards ? null : feedErrors[0]?.message ?? null);
  const feedErrorNotices = openError !== null
    ? []
    : feedErrors.slice(feedShowsCards ? 0 : 1).filter(({ notice }) => notice.open);
  // The space's own notices show in its lead tab only (SPEC_TABS.md, В19);
  // a tab's errors are its own and show wherever they happened.
  const showIndexingNotice = lead && indexingNoticeVisible && indexingStep !== null;
  const showFirstCardMarker = lead && firstCardSlug !== null;
  // The space's iCloud conflicts are told by its lead tab, whatever the state
  // of the side menu (SPEC_ICLOUD_CONFLICTS.md, ВК10); the notice decides
  // itself whether it shows.
  const showConflictsNotice = lead && vaultReady;
  const showNotifications = showConflictsNotice
    || feedErrorNotices.length > 0
    || actionFailures.length > 0
    || selectionCardError !== null
    || deleteKeptMedia !== null
    || deleteBlockError !== null
    || deleteCollectionFailure !== null
    || deleteCollectionKeptLinks !== null
    || showFirstCardMarker
    || showIndexingNotice;

  // The sidebar's filter row: the space switcher, the collections' filter
  // and New Collection. It stands in the top row beside the feed and at the
  // top of the sidebar's panel over the feed (SPEC_NARROW_WINDOW.md, У12);
  // one of the two is mounted at a time. A collapsed sidebar has none in the
  // top row (DESIGN_SYSTEM.md, «Одно название в ряду»).
  const renderSidebarFilterRow = () => (
    <div
      ref={sidebarRowRef}
      className="flex h-full min-w-0 flex-1"
      data-top-chrome-space-search-group=""
      data-row-fit={sidebarRowFit}
    >
      <VaultSwitcher
        currentPath={vaultPath}
        onVaultSelected={(path) => {
          navigate("/", { replace: true });
          onVaultSelected(path);
        }}
        onOpenInNewTab={tabPage ? openSpaceInNewTab : undefined}
        surface="topChrome"
      />
      <div
        aria-hidden="true"
        className="h-full w-px shrink-0 bg-border"
        data-top-chrome-search-separator=""
      />
      <SidebarSearchDropTarget
        {...sidebarSearchChromeDragGesture}
        remoteOver={remoteSearchOver}
        className={[
          // Empty, the field is chrome like the rest of the row; a
          // query gives it the table's surface (05.10.2026).
          "flex h-full min-w-0 flex-1 items-center",
          sidebarSearchHasValue ? "bg-sidebar" : "bg-chrome",
        ].filter(Boolean).join(" ")}
        data-sidebar-top-search-surface=""
      >
        <Input
          ref={sidebarSearchInputRef}
          {...SEARCH_INPUT_SUPPRESSION_PROPS}
          aria-label="Find or create collection"
          placeholder="Find or create..."
          // Overflowing text at the field's right edge dissolves, it
          // is not cut: a narrow panel used to slice the placeholder
          // through the middle of a letter. The field alone takes the
          // fade, so the clear button beside it stays whole. Same
          // curve the sidebar rows use (DESIGN_SYSTEM.md, «Растворение
          // кромок»).
          style={SIDEBAR_SEARCH_MASK_STYLE}
          variant="ghost"
          value={sidebarSearchQuery}
          onChange={(event) => handleSidebarSearchChange(event.target.value)}
          onKeyDown={handleSidebarSearchKeyDown}
          onFocus={sidebarKeyboardFocus.fieldFocused}
          onBlur={sidebarKeyboardFocus.fieldBlurred}
          className="h-full min-w-0 flex-1 rounded-0 bg-transparent px-3 py-0 font-mono text-sm text-muted-foreground placeholder:text-muted-foreground"
          data-sidebar-top-search=""
        />
        {sidebarSearchHasValue && (
          // A chrome icon button like its neighbours: the plate on
          // hover (05.10.2026, instead of the glyph-only exception).
          <Button
            type="button"
            variant="chrome"
            size="chrome-icon"
            aria-label="Clear collection search"
            // The filter's actions follow it.
            className="mr-1"
            // The caret stays in the field through the press: leaving the
            // field would forget the row it came from.
            onMouseDown={(event) => event.preventDefault()}
            onClick={handleClearSidebarSearch}
            data-sidebar-top-search-clear=""
          >
            <X aria-hidden="true" />
          </Button>
        )}
        {/* The sidebar column has no third row (03.10.2026): what lived
            over the table lives here, at the filter's right. Icon
            buttons 4px apart, 8px from the column's line. */}
        <div className="mr-2 flex shrink-0 items-center gap-1" data-sidebar-top-search-actions="">
          <Button
            type="button"
            variant="chrome"
            size="chrome-icon"
            plate="raised"
            aria-label="New Collection"
            shortcut={commandById("new-collection").combo}
            onClick={() => beginCreateCollection()}
            data-sidebar-new-collection=""
          >
            <Plus />
          </Button>
        </div>
      </SidebarSearchDropTarget>
    </div>
  );

  // The sidebar's list: beside the feed, or in the panel over it; one of
  // the two is mounted at a time (SPEC_NARROW_WINDOW.md, У4).
  const sidebarList = (
    <Sidebar
      onOpenElsewhere={tabPage ? handleOpenRouteElsewhere : undefined}
      previewsPending={previewsPending}
      collapsed={sidebarCollapsed}
      widthAnimating={sidebarWidthAnimating}
      widthTransition={sidebarWidthTransition}
      openWidth={sidebarOpenWidth}
      vaultPath={vaultPath}
      thumbsRootPath={thumbsRootPath ?? undefined}
      tags={orderedTags}
      currentTag={currentTag}
      orderedTags={orderedTags}
      channelPreviews={channelPreviews}
      totalBlocks={taxonomyLoaded ? totalBlocks : null}
      isDropDragging={
        blockDragActive
        || activeDragMediaAsset !== null
        || activeDragTextSelection !== null
      }
      isTagDragging={activeDragTag !== null}
      isCreatingChannel={isCreatingChannel}
      isCreatingChannelByKey={createRowByKey}
      onSetCreatingChannel={handleSetCreatingChannel}
      onDeleteTag={handleDeleteTagFromAll}
      onRenameTag={handleRenameTag}
      onCreateChannel={handleSidebarCreateCollection}
      onCheckCollectionName={checkCollectionName}
      onOpenBlock={handleSidebarOpenBlock}
      onOpenCardMenu={openCardActionsMenu}
      hoverPreviewFrozen={cardPointMenuOpen}
      remoteDropRowKey={remoteDropRowKey}
      onToggleTag={handleToggleTag}
      onCreateAndAssign={handleCreateTagFromMenu}
      onRequestRename={handleRequestRename}
      onRequestDelete={requestDeleteBlock}
      onNavClick={handleSidebarNavClick}
      onCardClose={handleSidebarCardClose}
      onScrollToTop={handleSidebarSameClick}
      keyboardNavigationFocus={sidebarKeyboardNavigationFocus}
      keyboardFocusRowKey={sidebarKeyboardFocus.rowKey}
      searchQuery={sidebarSearchQuery}
      linkedBlockSlug={renderedLinkedBlockSlug}
      linkedTags={renderedLinkedTags}
      onToggleLinkedTag={handleToggleTag}
      onBatchSetTag={handleBatchSetTag}
      detailChromeClosing={detailChromeClosing}
    />
  );

  // What ↵ does on the row under the keyboard's focus, as the bar names it (М6).
  const sidebarEnterName = sidebarKeyboardFocus.rowKey === null
    ? null
    : sidebarEnterLabel(sidebarKeyboardFocus.rowKey, sidebarKeyboardFocus.overCard, renderedLinkedTags);
  // An entry of the sidebar's commands: pressable when it has an act, a reference
  // otherwise. ↵ is named by the row's state.
  // The related lists' entries take the same shape (СК9); their ⌘K is the
  // open element's own chord.
  const sidebarBarEntry = (id: string, onClick?: () => void, name = commandById(id).name, combo = commandById(id).combo) => (
    <span
      data-bar-entry={id}
      className="inline-flex shrink-0 items-center"
      style={hiddenBarEntries.has(id) ? { display: "none" } : undefined}
    >
      <ActionButton chrome hotkey={combo} readOnly={onClick === undefined} onClick={onClick}>
        {name}
      </ActionButton>
    </span>
  );

  // The keyboard on a row of the open element's related lists, or in its text
  // or on its root with the lists there to go to (SPEC_KEYBOARD.md, СК9). The
  // sidebar's rows hold the bar while they hold the keyboard (М6).
  // The open element reports nothing once it goes (`onRelatedKeys`).
  const relatedOnScreen = sidebarKeyboardFocus.rowKey === null && relatedKeys !== null && relatedKeys.place !== null;
  const relatedRowFocused = relatedOnScreen && (relatedKeys.focus === "row" || relatedKeys.focus === "button");
  const relatedCrossing = relatedOnScreen && (relatedKeys.focus === "text" || relatedKeys.focus === "root")
    ? relatedKeys
    : null;
  const relatedRow = relatedOnScreen && relatedKeys.focus === "row" ? relatedKeys : null;
  // The buttons under the metadata: ↵ is named by the button in focus (СК10).
  const relatedButton = relatedOnScreen && relatedKeys.focus === "button" ? relatedKeys : null;

  // The bottom bar's commands: in the bar itself outside a narrow window,
  // in one row that scrolls sideways inside it in a narrow one (У13).
  const bottomBarEntries = (
    <>
      {/* Same command as the View menu item and the two-finger swipe. It
          leads because it changes the shape of the window itself. */}
      <span
        data-bar-entry="toggle-sidebar"
        className="inline-flex shrink-0 items-center"
        style={hiddenBarEntries.has("toggle-sidebar") ? { display: "none" } : undefined}
      >
        <ActionButton chrome hotkey={commandById("toggle-sidebar").combo} onClick={() => toggleSidebar()}>
          {sidebarShown ? "Hide Sidebar" : "Show Sidebar"}
        </ActionButton>
      </span>
      {/* The new collection is named in the sidebar list: with the sidebar
          hidden there is nowhere to name it, so the command leaves the bar. */}
      {sidebarShown && (
        <span
          data-bar-entry="new-collection"
          className="inline-flex shrink-0 items-center"
          style={hiddenBarEntries.has("new-collection") ? { display: "none" } : undefined}
        >
          <ActionButton chrome hotkey={commandById("new-collection").combo} onClick={() => beginCreateCollection()}>
            {commandById("new-collection").name}
          </ActionButton>
        </span>
      )}
      {/* A command appears only while it can be used, and contextual
          entries only append at the end of the group — what the user has
          already seen never shifts. During a selection the bar narrows to
          the selection's own commands: navigation and Focus leave, esc
          arrives. */}
      {orderedTags.length > 0 && sidebarShown && !hasSelection && (
        <span
          data-bar-entry="switch-collection"
          className="inline-flex shrink-0 items-center"
          style={hiddenBarEntries.has("switch-collection") ? { display: "none" } : undefined}
        >
          <ActionButton chrome hotkey={commandById("switch-collection").combo} readOnly>
            {commandById("switch-collection").name}
          </ActionButton>
        </span>
      )}
      {activeBlocks.length > 0 && renderedDetailBlock === null && !hasSelection && sidebarKeyboardFocus.rowKey === null && (
        <span
          data-bar-entry="navigate"
          className="inline-flex shrink-0 items-center"
          style={hiddenBarEntries.has("navigate") ? { display: "none" } : undefined}
        >
          <ActionButton chrome hotkey={commandById("navigate").combo} readOnly>
            {commandById("navigate").name}
          </ActionButton>
        </span>
      )}
      {hasFocusedItem && !hasSelection && (
        <span
          data-bar-entry="open-focused"
          className="inline-flex shrink-0 items-center"
          style={hiddenBarEntries.has("open-focused") ? { display: "none" } : undefined}
        >
          <ActionButton
            chrome
            hotkey={commandById("open-focused").combo}
            onClick={() => activateFocusedRef.current?.()}
          >
            {commandById("open-focused").name}
          </ActionButton>
        </span>
      )}
      {/* Pressable: the menu opens at the focused element — in the feed at
          its card, over an open element in its top menu. The chord shown
          is the one that opens this menu here: each surface's command
          has its own binding (Ф11). */}
      {(renderedDetailBlock !== null || feedCardMenuAvailable) && sidebarKeyboardFocus.rowKey === null && !relatedRowFocused && (
        <span
          data-bar-entry="element-menu"
          className="inline-flex shrink-0 items-center"
          style={hiddenBarEntries.has("element-menu") ? { display: "none" } : undefined}
        >
          <ActionButton
            chrome
            hotkey={barMenuCommand.combo}
            onClick={() => {
              if (renderedDetailBlock) {
                setDetailMenuOpenRequestSequence((current) => current + 1);
                return;
              }
              cardMenuActivateRef.current?.();
            }}
          >
            {barMenuCommand.name}
          </ActionButton>
        </span>
      )}
      {renderedDetailBlock !== null && sidebarKeyboardFocus.rowKey === null && !relatedRowFocused && (
        <span
          data-bar-entry="close-element"
          className="inline-flex shrink-0 items-center"
          style={hiddenBarEntries.has("close-element") ? { display: "none" } : undefined}
        >
          <ActionButton
            chrome
            hotkey={commandById("close-element").combo}
            onClick={() => handleDetailClose()}
          >
            {commandById("close-element").name}
          </ActionButton>
        </span>
      )}
      {hasSelection && renderedDetailBlock === null && (
        <span
          data-bar-entry="clear-selection"
          className="inline-flex shrink-0 items-center"
          style={hiddenBarEntries.has("clear-selection") ? { display: "none" } : undefined}
        >
          <ActionButton
            chrome
            hotkey={commandById("clear-selection").combo}
            onClick={() => selectionClearRef.current?.()}
          >
            {commandById("clear-selection").name}
          </ActionButton>
        </span>
      )}
      {/* The way into the related lists, under the text or beside it, and the
          row's own commands while one holds the keyboard; the element's
          Command and Close have left (SPEC_KEYBOARD.md, СК9). */}
      {relatedCrossing !== null && sidebarBarEntry(
        relatedCrossing.place === "below" ? "element-to-related-below" : "element-to-related-beside",
        relatedCrossing.enter,
      )}
      {relatedButton !== null && (
        <>
          {sidebarBarEntry("related-buttons-navigate")}
          {relatedButton.buttonName !== null && sidebarBarEntry("related-open", relatedButton.open, relatedButton.buttonName)}
          {relatedButton.hasRows && sidebarBarEntry("related-to-list", relatedButton.toRows)}
          {sidebarBarEntry("related-back", relatedButton.back)}
        </>
      )}
      {relatedRow !== null && (
        <>
          {sidebarBarEntry("related-navigate")}
          {sidebarBarEntry("related-open", relatedRow.open)}
          {sidebarBarEntry("related-menu", relatedRow.openMenu, commandById("element-menu-open").name, commandById("element-menu-open").combo)}
          {sidebarBarEntry("related-back", relatedRow.back)}
        </>
      )}
      {/* The keyboard's focus on a sidebar row (SPEC_KEYBOARD.md, М6): the card's
          commands have left with the card's focus. Everything's row has no menu. */}
      {sidebarKeyboardFocus.rowKey !== null && (
        <>
          {sidebarBarEntry("sidebar-navigate")}
          {sidebarEnterName !== null && sidebarBarEntry("sidebar-open", sidebarKeyboardFocus.open, sidebarEnterName)}
          {sidebarKeyboardFocus.rowKey !== SIDEBAR_ALL_ROW_KEY
            && sidebarBarEntry("sidebar-menu", sidebarKeyboardFocus.openMenu)}
          {sidebarBarEntry("sidebar-go", sidebarKeyboardFocus.go)}
          {sidebarBarEntry("sidebar-unfocus", sidebarKeyboardFocus.unfocus, sidebarSearchHasValue ? "Clear" : undefined)}
        </>
      )}
      {!sidebarNarrow && <div className="flex-1" data-bar-spacer="" />}
      <span
        data-bar-entry="find-elements"
        className="inline-flex shrink-0 items-center"
        style={hiddenBarEntries.has("find-elements") ? { display: "none" } : undefined}
      >
        <ActionButton
          chrome
          hotkey={commandById("find-elements").combo}
          onClick={toggleSearchOverlay}
        >
          {commandById("find-elements").name}
        </ActionButton>
      </span>
      {/* Settings sits at the far edge: the rarest command must not spend
          the bar's best real estate. */}
      <span
        data-bar-entry="settings"
        className="inline-flex shrink-0 items-center"
        style={hiddenBarEntries.has("settings") ? { display: "none" } : undefined}
      >
        <ActionButton chrome hotkey={commandById("settings").combo} onClick={() => handleOpenSettings()}>
          {commandById("settings").name}
        </ActionButton>
      </span>
    </>
  );

  // The open card's body, full page or in its window over the right part
  // (SPEC_ELEMENT_PEEK.md, О8): the same card sized by the window or its frame.
  const renderDetail = (
    block: LightElement | IndexedElement,
    isClosing: boolean,
    sizedBy: "window" | "frame",
  ) => (
    <Suspense fallback={null}>
      <DetailView
        block={block}
        scrollAnchor={selectedBlockAnchor}
        vaultPath={vaultPath}
        thumbsRootPath={thumbsRootPath ?? undefined}
        isClosing={isClosing}
        topChromeMode="external"
        sizedBy={sizedBy}
        onClose={handleDetailClose}
        onNavigate={handleDetailNavigate}
        tags={orderedTags}
        currentTag={currentTag}
        onToggleTag={handleToggleTag}
        onCreateAndAssign={handleCreateTagFromMenu}
        onRequestRename={handleRequestRename}
        onRequestDelete={requestDeleteBlock}
        onCreateMediaAssetCard={handleMediaAssetCreateCard}
        onCreateChannelAndMediaAssetCard={handleMediaAssetCreateChannelAndCard}
        onRenameMediaAsset={handleMediaAssetRename}
        onRemoveMediaAssetFromCard={handleMediaAssetRemoveFromCard}
        onDeleteMediaAsset={handleMediaAssetDelete}
        onDeleteSourceVideo={handleSourceVideoDelete}
        onSourceVideoDownloaded={handleSourceVideoDownloaded}
        onOpenImagePreview={setImagePreview}
        onOpenRelatedNote={handleOpenRelatedNote}
        onOpenAuthorFeed={handleOpenAuthorFeed}
        onTextSelectionDrop={handleTextSelectionDrop}
        onCreateChannelAndTextSelectionCard={handleTextSelectionCreateChannelAndCard}
        onTextSelectionDelete={handleTextSelectionDelete}
        onRelatedKeys={isClosing ? undefined : setRelatedKeys}
        onTagsChanged={() => {
          void reloadAllSnapshots();
        }}
      />
    </Suspense>
  );

  return (
    // Cards tell a preview still being built from a lost file (SPEC_ELEMENT_MEDIA_GEOMETRY.md).
    <PreviewsPendingContext.Provider value={previewsPending}>
    {/* Every collection picker of the tab checks a new name by the one rule
        (SPEC_DEEP_AUDIT.md, Е6.2). */}
    <CollectionNameCheckContext.Provider value={checkNewCollectionName}>
    <DndContext
      sensors={sensors}
      collisionDetection={sidebarPointerWithin}
      autoScroll={{ canScroll: (el) => el.hasAttribute("data-sidebar-scroll") }}
      onDragStart={handleDndStart}
      onDragEnd={handleDndEnd}
      onDragCancel={handleDndCancel}
    >
    <ChromeShell
      // Under the tab bar, whose own separator is this page's top line (В43).
      topEdge={!tabPage}
      style={{ minWidth: APP_MIN_WIDTH_PX }}
      ref={topRowWrap.hostRef}
      data-top-row={topRowWrap.fit}
      // The width's way, for the second row's left edge (global.css, С1).
      data-sidebar-width-animating={sidebarWidthPhase ?? undefined}
      // The sidebar over the feed lies over the whole page, from the top row
      // to the window's bottom (SPEC_NARROW_WINDOW.md, У4).
      className="relative"
    >
      {/* Top toolbar */}
      <ChromeRow as="header" separator="bottom"
        ref={setTopRowHost}
        data-tauri-drag-region
        className={topChromeSurfaceClass}
        // Under the scrim while the sidebar lies over the feed (У6).
        inert={sidebarOverlay.open}
      >
        {/* The sidebar's filter row stands here while the sidebar stands open
            beside the feed; over the feed it lives in the sidebar's panel
            alone, with the space switcher (SPEC_NARROW_WINDOW.md, У12), and a
            collapsed sidebar has none in the row (DESIGN_SYSTEM.md, «Одно
            название в ряду»; user's decision of 11.11.2026). */}
        {sidebarBesideMounted && (
          <div
            // Laid out by the sidebar's width, which does not inherit
            // (sidebarWidth.ts): as wide as the sidebar, 0 collapsed. The box
            // stays while the sidebar beside the feed does, so a collapse and
            // an opening move its width to none and back with the panel's.
            ref={sidebarWidthHost}
            data-tauri-drag-region
            data-app-top-sidebar-segment=""
            className={cn(
              "flex h-full shrink-0 items-center overflow-hidden",
              // Its line parts space and place, and goes with the row it ends
              // (11.10.2026): at rest collapsed the box is empty, 0 wide.
              sidebarBesideOpenShown && "border-r border-sidebar-border",
            )}
            style={{
              width: "var(--sidebar-width)",
              // The width animates only for a collapse or an opening, by the
              // panel's own motion at the level (SPEC_MOTION_LEVELS.md, С1): a
              // window's resize squeezes it at once (SPEC_NARROW_WINDOW.md,
              // У1), and so do Off and a key, whose near-zero transitions of
              // every property would hold it a frame.
              transition: sidebarWidthTransition,
            }}
            // Leaving with a collapse or past the threshold (У7), what is
            // left of the row answers nothing.
            inert={sidebarCollapsed || sidebarNarrow}
          >
            {/* The row starts with the space switcher: the traffic lights and
                the sidebar button live in the window's tab bar above this page
                (SPEC_TABS.md, В43, РП6). */}
            {sidebarBesideOpenShown && renderSidebarFilterRow()}
          </div>
        )}
        <div
          ref={topRowWrap.rowRef}
          data-tauri-drag-region
          data-motion-key={topRowsByKey ? "" : undefined}
          className="relative flex h-full min-w-0 flex-1 items-center"
        >
          {/* The place's name: first in the row with the sidebar hidden,
              after the sidebar's segment beside it. While the row names no
              place (topRowPath.ts; user's decision of 11.11.2026), an open
              card's name full page or the card's window with the sidebar
              hidden, it fades out of the row's flow and back in. A
              collection's name renames it with a click, by the sidebar's
              rename and its check (user's decision of 31.10.2026). */}
          <TopCollectionSwitcher
            shown={!(placeReplaced && detailChromeEntered)}
            overlay={placeReplaced}
            currentTag={currentTag}
            currentAuthor={currentLocation.kind === "author" ? currentLocation.author : undefined}
            onRename={handleRenameTag}
            onCheckName={checkCollectionName}
            selectionActive={hasSelection}
            joinsNext
          />
          {/* No third row: what it held over the feed joins this row after
              the place's name, or takes the row in its place
              (DESIGN_SYSTEM.md, «Верхние ряды»). */}
          <MainSecondaryTopBar
            detailBlock={topRowDetailBlock}
            detailEntered={detailChromeEntered}
            viewMode={feedViewMode}
            viewModeSwitch={!onAuthorPlace}
            onViewModeChange={handleTopRowViewModeChange}
            vaultPath={vaultPath}
            tags={orderedTags}
            currentTag={currentTag}
            onToggleTag={handleToggleTag}
            onCreateAndAssign={handleCreateTagFromMenu}
            onRequestRename={handleRequestRename}
            onRenameFile={handleRenameBlock}
            onCheckFileName={handleCheckFileName}
            nameFieldRef={topRowNameFieldRef}
            onRequestDelete={requestDeleteBlock}
            onDetailClose={handleDetailClose}
            onDetailCollapse={offersPeekCollapse(detailViewInputs) ? handlePeekCollapse : undefined}
            detailMenuOpenRequestSequence={detailMenuOpenRequestSequence}
            selectionActive={hasSelection}
            selectionHostRef={setSelectionCommandsHost}
          />
          {/* A tab's settings menu lives in its window's tab bar (В43). */}
          {!tabPage && <AppSettingsMenu onSelectSection={handleOpenSettings} />}
        </div>
      </ChromeRow>



      {/* Body: sidebar + main. Positioned for the resize handle's catch, which
          takes the body's height and so stops above the bottom bar. */}
      <div className="relative flex min-h-0 flex-1">
      {sidebarBesideMounted && sidebarList}

      {/* A collapsed panel has no line to grab: the sidebar button opens it.
          Over the feed the panel has no edge to drag either (У4). */}
      {!sidebarNarrow && !sidebarCollapsed && (
        <SidebarResizeHandle
          isResizing={sidebarResizing}
          topRowHost={topRowHost}
          width={sidebarWidth}
          disabled={
            blockDragActive
            || activeDragMediaAsset !== null
            || activeDragTag !== null
            || activeDragTextSelection !== null
          }
          onResizeStart={startResize}
          onResizeUpdate={updateResize}
          onResizeEnd={endResize}
          onResizeTo={resizeSidebarTo}
        />
      )}

      <main
        ref={mainRef}
        className="relative isolate min-h-0 flex-1 overflow-hidden"
        style={{ minWidth: APP_MAIN_MIN_WIDTH_PX }}
        // Below the top row's second row when there is one (У10).
        data-below-top-row=""
        // Under the scrim while the sidebar lies over the feed (У6).
        inert={sidebarOverlay.open}
      >
        {blockingError !== null && (
          <div className="flex h-full items-center justify-center p-8" data-feed-error-block="">
            <p className="text-sm text-destructive">{blockingError}</p>
          </div>
        )}
        <Routes>
          <Route
            element={
              <PageShell
                onKeyboardFocusChange={reportKeyboardFocus}
                onCardMenuShortcutChange={reportCardMenuCommand}
                onSelectionCommandChange={reportSelectionCommand}
                onKeyboardFocusLeave={sidebarKeyboardFocus.enter}
                onKeyboardFocusReturnChange={reportFeedKeyboardFocus}
                selectionCommandsHost={selectionCommandsHost}
                blocks={activeBlocks}
                vaultPath={vaultPath}
                thumbsRootPath={thumbsRootPath ?? undefined}
                thumbVersions={feedThumbVersions}
                tags={orderedTags}
                currentTag={currentTag}
                location={currentLocation}
                viewMode={feedViewMode}
                graphPreferences={graphPreferences}
                graphCollectionEntry={graphCollectionEntry}
                routeSnapshotReady={gridRouteSnapshotReady}
                scrollToTop={scrollToTopSignal}
                blockDragActive={blockDragActive}
                detailOpen={Boolean(renderedDetailBlock)}
                selectedBlockSlug={renderedDetailBlock?.slug ?? null}
                keyboardNavigationDisabled={gridKeyboardNavigationDisabled || sidebarKeyboardFocus.rowKey !== null}
                restoreFocusSlug={gridFocusRestore?.slug ?? null}
                restoreFocusSequence={gridFocusRestore?.sequence ?? 0}
                onBlockClick={handleBlockClick}
                onOpenBlockElsewhere={tabPage ? handleOpenBlockElsewhere : undefined}
                onToggleTag={handleToggleTag}
                onCreateAndAssign={handleCreateTagFromMenu}
                onLoadBlockTags={handleLoadBlockTags}
                onBatchSetTag={handleBatchSetTag}
                onCreateAndAssignBatch={handleCreateTagFromBatchMenu}
                onPrepareDeleteSelectedBlocks={handlePrepareDeleteSelectedBlocks}
                onDeleteSelectedBlocks={handleDeleteSelectedBlocks}
                onMergeSelectedBlocks={handleMergeSelectedBlocks}
                onCardMenuOpenChange={handleCardMenuOpenChange}
                onRequestRename={handleRequestRename}
                onRequestDelete={requestDeleteBlock}
                onColumnCountChange={handleColumnCountChange}
                hasMoreBlocks={hasMoreBlocks}
                loadingMoreBlocks={loadingMoreBlocks}
                onLoadMoreBlocks={loadMoreBlocks}
                onOpenBlock={openDetailBlock}
                onOpenCardMenu={openCardActionsMenu}
                hoverPreviewFrozen={cardPointMenuOpen}
                onNavigateCollection={handleTopCollectionNavigate}
                onRenameCollection={handleRenameTag}
                onCheckCollectionName={checkCollectionName}
                onDeleteCollection={handleDeleteTagFromAll}
                acceptGraphRevision={acceptGraphRevision}
                onInstallClipper={revealClipperExtensionFolder}
                spaceOnboardingOwed={spaceOnboardingOwed}
                firstIndexProgress={isSyncing ? syncProgress : null}
                vaultIndexing={isSyncing || indexRereadAfterLoadId !== null}
                onScrollPositionChange={handleScrollPositionChange}
                restoreScrollAnchor={scrollRestoreAnchor}
                onScrollAnchorRestored={handleScrollAnchorRestored}
              />
            }
          >
            <Route index element={<AllBlocksPage />} />
            <Route path="channel/:tag" element={<ChannelPage />} />
            <Route path="author/:author" element={<AuthorPage />} />
          </Route>
        </Routes>

        {/* A sidebar thumbnail's card joins the open collection when dropped
            on its feed or graph; an open card covers both. */}
        {currentTag !== undefined && !renderedDetailBlock && (
          <OpenCollectionDropTarget tag={currentTag} remoteOver={remoteFeedOver} />
        )}

        {/* The full page, unseen and out of reach while the window goes to it
            and laid out for the frame it is handed over in (О17). */}
        {renderedDetailBlock && (detailView === "full" || cardHandover === "toWindow") && (
          cardHandover === "toFull"
            ? (
              <div className="contents" style={FULL_PAGE_HELD_STYLE} inert data-detail-held="">
                {renderDetail(renderedDetailBlock, detailChromeClosing, "window")}
              </div>
            )
            : renderDetail(renderedDetailBlock, detailChromeClosing, "window")
        )}


        <DeleteBlockDialog
          open={deleteTargetSlug !== null}
          vaultPath={vaultPath}
          thumbsRootPath={thumbsRootPath ?? undefined}
          plan={deletePlan}
          error={deletePlanError}
          onOpenChange={(open) => {
            if (!open) closeDeleteDialog();
          }}
          onKeepMedia={() => confirmDeleteBlock(false)}
          onDeleteMedia={() => confirmDeleteBlock(Boolean(deletePlan?.unused_media.length))}
        />
        <OpenCardTabsDialog
          count={cardTabsAsked}
          onCancel={() => answerCardTabsAsked(false)}
          onConfirm={() => answerCardTabsAsked(true)}
        />
      </main>

      {/* Dev button styles: which style a switch turned on. */}
      <ButtonStyleNotice />

      {/* Keep Downloaded is advice about the space: its lead tab gives it (В19). */}
      {lead && <CloudRecommendation vaultPath={vaultPath} refreshToken={cloudAdviceToken} />}

      {showNotifications && (
        <NotificationAnchor>
          <div className="grid justify-items-end gap-2">
            {feedErrorNotices.map(({ key, title, message, notice }) => (
              <NotificationCard key={key} title={title} onClose={notice.dismiss}>
                <p className="text-sm text-destructive" data-feed-error-notice={key}>{message}</p>
              </NotificationCard>
            ))}
            <ActionFailureNotices failures={actionFailures} />
            {selectionCardError !== null && (
              // An action's failure, never the feed's state: a notice whether
              // or not the feed shows cards.
              <NotificationCard title="Could not create an element" onClose={() => setSelectionCardError(null)}>
                <p className="text-sm text-destructive" data-feed-error-notice="selection-card">
                  {selectionCardError}
                </p>
              </NotificationCard>
            )}
            {deleteKeptMedia !== null && (
              // This tab's own deletion: its notice shows here, lead or not.
              <DeleteKeptMediaNotice
                media={deleteKeptMedia}
                onClose={() => setDeleteKeptMedia(null)}
              />
            )}
            {deleteBlockError !== null && (
              // The window closed on the press: the failure shows here, in
              // the tab that deleted, lead or not.
              <NotificationCard title={DELETE_ELEMENT_FAILED_TITLE} onClose={() => setDeleteBlockError(null)}>
                <p className="text-sm text-destructive" data-delete-failed-notice="element">
                  {deleteBlockError}
                </p>
              </NotificationCard>
            )}
            {deleteCollectionFailure !== null && (
              <NotificationCard
                title={DELETE_COLLECTION_FAILED_TITLE}
                onClose={() => setDeleteCollectionFailure(null)}
              >
                <p className="text-sm text-muted-foreground" data-delete-failed-summary="collection">
                  {deleteCollectionFailure.summary}
                </p>
                <p className="text-sm text-destructive" data-delete-failed-notice="collection">
                  {deleteCollectionFailure.error}
                </p>
              </NotificationCard>
            )}
            {deleteCollectionKeptLinks !== null && (
              <NotificationCard
                title={DELETE_COLLECTION_KEPT_LINKS_TITLE}
                onClose={() => setDeleteCollectionKeptLinks(null)}
              >
                <p className="text-sm text-muted-foreground" data-delete-kept-links="">
                  {deleteCollectionKeptLinksText(
                    deleteCollectionKeptLinks.label,
                    deleteCollectionKeptLinks.slugs,
                  )}
                </p>
              </NotificationCard>
            )}
            {showConflictsNotice && (
              // A new space starts with a notice that was never closed.
              <VaultConflictsNotice key={vaultPath} vaultReady={vaultReady} />
            )}
            {showConflictsNotice && (
              // The notes the space's passes could not read (Е6.17): a
              // notice of the space, so its lead tab gives it.
              <IndexErrorsNotice key={`${vaultPath}:index-errors`} />
            )}
            {showIndexingNotice && indexingStep !== null && (
              // The opening counts out loud in the corner (О13): one card,
              // notes and then previews.
              <IndexingProgress
                spaceName={vaultPath.replace(/\/+$/, "").split("/").pop() ?? vaultPath}
                step={indexingStep}
              />
            )}
            {showFirstCardMarker && firstCardSlug !== null && (
              <FirstCardMarkerCard
                fileName={`${firstCardSlug.split("/").pop() ?? firstCardSlug}.md`}
                onReveal={() => {
                  revealInFinder(`${vaultPath}/${firstCardSlug}.md`);
                  setFirstCardSlug(null);
                }}
                onClose={() => setFirstCardSlug(null)}
              />
            )}
          </div>
        </NotificationAnchor>
      )}

      <RenameBlockDialog
        open={renamingBlock !== null}
        currentSlug={renamingBlock?.slug ?? null}
        onOpenChange={(open) => {
          if (!open) {
            setRenamingBlock(null);
          }
        }}
        onRename={async (currentSlug, newStem) => {
          const current =
            (selectedBlock && selectedBlock.slug === currentSlug ? selectedBlock : null)
            ?? renamingBlock;
          if (!current) {
            throw { kind: "element_not_found", slug: currentSlug } as const;
          }
          await handleRenameBlock(current, newStem);
          setRenamingBlock(null);
        }}
      />

      <SearchOverlay
        open={searchOverlayOpen}
        query={searchOverlayQuery}
        vaultPath={vaultPath}
        thumbsRootPath={thumbsRootPath ?? undefined}
        onQueryChange={setSearchOverlayQuery}
        onClose={() => setSearchOverlayOpen(false)}
        onOpenBlock={handleSearchOverlayOpenBlock}
        loadBlockTags={handleLoadBlockTags}
        tags={orderedTags}
        currentTag={currentTag}
        onToggleTag={handleToggleTag}
        onCreateAndAssign={handleCreateTagFromMenu}
        onRequestRename={setRenamingBlock}
        onRequestDelete={requestDeleteBlock}
        scrimHandedOver={searchOverlayOpen && searchScrimHandedOver}
      />
      <CardPointMenuHost
        handleRef={cardPointMenuRef}
        vaultPath={vaultPath}
        tags={orderedTags}
        currentTag={currentTag}
        onToggleTag={handleToggleTag}
        onCreateAndAssign={handleCreateTagFromMenu}
        onRequestRename={handleRequestRename}
        onRequestDelete={requestDeleteBlock}
        onOpenChange={setCardPointMenuOpen}
      />
    </div>{/* end body */}

        {/* SPEC_ELEMENT_PEEK.md: the card in its window over the right
            part, from the top rows' top to the bottom bar beside the sidebar
            (user's decision of 23.10.2026). It outlives its card while it
            leaves. */}
        <CardPeekArea areaRef={peekAreaRef} top={topRowHost} sides={mainRef} onWidth={handlePeekAreaWidth}>
        <CardPeek
          block={detailView === "peek" ? selectedBlock : null}
          opening={peekOpening}
          exit={peekExit}
          placeReady={gridRouteSnapshotReady}
          areaRef={peekAreaRef}
          onClose={handleDetailClose}
          onReopen={openDetailBlock}
          onHandOver={handleCardHandOver}
        >
          {(block) => (
            // The header stands above the card, which fills the rest (О9).
            <div className="absolute inset-0 flex flex-col">
              <CardPeekPlate
                block={block}
                vaultPath={vaultPath}
                tags={orderedTags}
                currentTag={currentTag}
                onToggleTag={handleToggleTag}
                onCreateAndAssign={handleCreateTagFromMenu}
                onRequestRename={handleRequestRename}
                onRequestDelete={requestDeleteBlock}
                onRenameFile={handleRenameBlock}
                onCheckFileName={handleCheckFileName}
                nameFieldRef={peekNameFieldRef}
                onExpand={handlePeekExpand}
                onClose={handleDetailClose}
                menuOpenRequestSequence={detailMenuOpenRequestSequence}
              />
              {/* The window fades its content itself (О11): the card stays
                  drawn while it leaves. */}
              <div className="relative min-h-0 flex-1">
                {renderDetail(block, false, "frame")}
              </div>
            </div>
          )}
        </CardPeek>
        </CardPeekArea>


      {!bottomActionBarHidden && (
        <ChromeRow separator="top"
          // The left end stands under the sidebar column: the first button's
          // plate lines up under the row names (--sidebar-label-inset, 16px),
          // the one exception to the 8px chrome inset (user's decision of
          // 07.10.2026). It stays there with the sidebar hidden: the first
          // entry is Show/Hide Sidebar itself, and the button just clicked
          // must not jump under the pointer. The right end is ordinary
          // chrome, on --chrome-edge-pad.
          ref={attachBottomBar}
          className="gap-2 bg-accent pl-[var(--sidebar-label-inset)] pr-[var(--chrome-edge-pad)]"
          data-bottom-action-bar=""
          // Under the scrim while the sidebar lies over the feed (У6).
          inert={sidebarOverlay.open}
        >
          {/* In a narrow window every command stands at the left in one row,
              which scrolls sideways when it does not fit, its edges
              dissolving; outside it the bar is as it was, the rarest
              entries hidden first (SPEC_NARROW_WINDOW.md, У13). */}
          {sidebarNarrow ? (
            <FadeScrollRow className="h-full flex-1 gap-2" data-bottom-bar-row="">
              {bottomBarEntries}
            </FadeScrollRow>
          ) : bottomBarEntries}
        </ChromeRow>
      )}

      {/* An author's feed is a computed selection a dropped file cannot
          join: the drop zone stays off there (SPEC_ELEMENT_ASSOCIATIONS.md). */}
      {!onAuthorPlace && (
        <Suspense fallback={null}>
          <DropZone
            currentTag={currentTag}
            onBlocksCreated={() => {
              void reloadAllSnapshots();
            }}
          />
        </Suspense>
      )}
      {sidebarNarrow && (
        <SidebarOverlay
          open={sidebarOverlay.open}
          byKey={sidebarOverlay.byKey}
          // Escape under the keyboard's focus is the focus's own (М8); the panel
          // hears it first.
          onClose={sidebarKeyboardFocus.rowKey !== null ? sidebarKeyboardFocus.unfocus : closeSidebarOverlay}
          header={(
            <ChromeRow separator="bottom" className={topChromeSurfaceClass}>
              {/* Over the feed the space switcher lives here alone (У12). */}
              <div className="flex h-full min-w-0 flex-1 items-center overflow-hidden border-r border-sidebar-border">
                {renderSidebarFilterRow()}
              </div>
            </ChromeRow>
          )}
        >
          {sidebarList}
        </SidebarOverlay>
      )}
      <ImagePreviewOverlay
        ref={imagePreviewHandleRef}
        preview={imagePreview}
        onClose={() => setImagePreview(null)}
      />
    </ChromeShell>

    <DragOverlay
      dropAnimation={overlayDressing === "row" ? tagRowDropAnimation() : null}
      modifiers={overlayDressing === "row" ? TAG_ROW_OVERLAY_MODIFIERS : POINT_OVERLAY_MODIFIERS}
      style={{ pointerEvents: "none" }}
    >
      {activeDragBlocks.length > 0 && (
        // Drawn outside, the page's card goes unseen and keeps its box, which
        // the page's targets are found by (SPEC_OUTSIDE_WINDOW.md, ПК2).
        <div style={cardDrag.shownOutside ? { visibility: "hidden" } : undefined} data-drag-shown-outside={cardDrag.shownOutside ? "" : undefined}>
          <DragCardStackPreview
            blocks={renderedDragBlocks}
            thumbVersions={feedThumbVersions}
            vaultPath={vaultPath}
            thumbsRootPath={thumbsRootPath ?? undefined}
          />
        </div>
      )}
      {activeDragMediaAsset && activeDragMediaAsset.src && (
        // Single sizing owner: the img box. A max-h/max-w pair on an <img>
        // always yields an aspect-true box, so no object-fit is needed. The
        // frame is decoration only — it shrink-wraps the image (inline-flex)
        // and carries border/radius/shadow. Giving the frame its own max-*
        // double-constrains the geometry: the border eats into the clamped
        // box and background slivers leak around the image.
        <div className="pointer-events-none inline-flex overflow-hidden rounded-1 border border-border bg-background shadow-lg">
          <img
            src={activeDragMediaAsset.src}
            alt=""
            className="max-h-48 max-w-64"
            draggable={false}
          />
        </div>
      )}
      {activeDragTextSelection && (
        <div className="pointer-events-none w-72 max-w-[calc(100vw-2rem)] rounded-1 border border-border bg-background px-3 py-2 text-sm shadow-lg">
          <p
            className="overflow-hidden whitespace-pre-wrap text-foreground"
            style={{
              display: "-webkit-box",
              WebkitBoxOrient: "vertical",
              WebkitLineClamp: 3,
            }}
          >
            {activeDragTextSelection.selectedText}
          </p>
        </div>
      )}
      {activeDragTag && (
        <SidebarTagRowDragPreview
          label={collectionRefLabel(activeDragTag)}
          count={orderedTags.find((tc) => tc.tag === activeDragTag)?.count ?? 0}
          cards={channelPreviews.get(activeDragTag) ?? []}
          previewsPending={previewsPending}
        />
      )}
    </DragOverlay>
    </DndContext>
    </CollectionNameCheckContext.Provider>
    </PreviewsPendingContext.Provider>
  );
}

// ─── Route context ─────────────────────────────────────────────────────────

interface RouteContext {
  blocks: LightElement[];
  vaultPath: string;
  thumbsRootPath?: string;
  thumbVersions: ReadonlyMap<string, number>;
  tags: TagCount[];
  currentTag?: string;
  /** The place the feed shows (SPEC_ELEMENT_ASSOCIATIONS.md, «Лента автора»). */
  location: TabLocation;
  viewMode: MainViewMode;
  graphPreferences: GraphPreferences;
  graphCollectionEntry: GraphCollectionEntry;
  routeSnapshotReady: boolean;
  scrollToTop: number;
  blockDragActive: boolean;
  detailOpen: boolean;
  selectedBlockSlug: string | null;
  keyboardNavigationDisabled: boolean;
  restoreFocusSlug: string | null;
  restoreFocusSequence: number;
  onBlockClick: (block: LightElement) => void;
  onOpenBlockElsewhere?: (block: LightElement, newWindow: boolean) => void;
  onToggleTag: (slug: string, tag: string, hasTag: boolean) => void;
  onCreateAndAssign: (tag: string, blockSlug: string) => void;
  onLoadBlockTags: (slugs: string[]) => Promise<Map<string, string[]>>;
  onBatchSetTag: (slugs: string[], tag: string, connected: boolean) => MembershipAnswer;
  onCreateAndAssignBatch: (tag: string, slugs: string[]) => void | Promise<unknown>;
  onPrepareDeleteSelectedBlocks: (slugs: string[]) => Promise<DeleteElementsPlan>;
  onDeleteSelectedBlocks: DeleteSelectionAction;
  onMergeSelectedBlocks: (orderedSlugs: string[]) => void | Promise<void>;
  onGroupSelectionStart?: () => void;
  onCardMenuOpenChange?: (slug: string, open: boolean) => void;
  onRequestRename: (block: LightElement | IndexedElement) => void;
  onRequestDelete: (slug: string) => void;
  onColumnCountChange: (count: number) => void;
  hasMoreBlocks: boolean;
  loadingMoreBlocks: boolean;
  onLoadMoreBlocks: () => void;
  onOpenBlock: (block: LightElement | IndexedElement) => void;
  onOpenCardMenu: (block: LightElement | IndexedElement, point: { x: number; y: number }) => void;
  hoverPreviewFrozen: boolean;
  onNavigateCollection: (collectionRef?: string) => void;
  /// The collection's commands from its pill in the graph: the sidebar's and
  /// the top row's (SPEC_GRAPH_VIEW.md, «Меню коллекции и переименование на
  /// месте»).
  onRenameCollection: (tag: string, name: string) => Promise<string>;
  onCheckCollectionName: (tag: string, name: string) => Promise<string | null>;
  onDeleteCollection: (tag: string) => void;
  acceptGraphRevision: (revision: ProjectionRevision) => boolean;
  /// How to open what the active view has focused, or null when nothing is.
  onKeyboardFocusChange: (activate: (() => void) | null) => void;
  onCardMenuShortcutChange: (activate: (() => void) | null) => void;
  onSelectionCommandChange: (clear: (() => void) | null) => void;
  /// The keyboard's way into the sidebar and back (SPEC_KEYBOARD.md, «Sidebar»).
  onKeyboardFocusLeave: () => boolean;
  onKeyboardFocusReturnChange: (feed: FeedKeyboardFocus | null) => void;
  selectionCommandsHost: HTMLElement | null;
  /// Offered by the empty-space onboarding, which is the only place in the app
  /// that can introduce the clipper to someone who has never seen it.
  onInstallClipper: () => void | Promise<void>;
  spaceOnboardingOwed: boolean | null;
  firstIndexProgress: { processed: number; total: number } | null;
  vaultIndexing: boolean;
  /// The tab's memory of the feed's scroll (SPEC_TABS.md, В31, В40).
  onScrollPositionChange: (read: () => ScrollAnchor | null) => void;
  restoreScrollAnchor: ScrollAnchor | null;
  onScrollAnchorRestored: () => void;
}

/// The open collection's feed or graph as a drop target for the card of a
/// sidebar thumbnail (SPEC_FRONTEND.md, «Бросок миниатюры в открытую
/// коллекцию»). It covers the right part of the window, lets the pointer
/// through, and is off for every other drag. While the card is over it, it
/// wears the design system's isolated drop target frame.
function OpenCollectionDropTarget({ tag, remoteOver }: { tag: string; remoteOver: boolean }) {
  const { active } = useDndContext();
  const carriesThumbnail = active !== null && isSidebarThumbnailDragId(active.id);
  const { setNodeRef, isOver } = useDroppable({
    id: openCollectionDropId(tag),
    disabled: !carriesThumbnail,
  });
  return (
    <div
      ref={setNodeRef}
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-0 z-20",
        (isOver || remoteOver) && "ring-2 ring-ring ring-inset",
      )}
      data-open-collection-drop={tag}
      data-open-collection-drop-over={isOver || remoteOver ? "true" : undefined}
    />
  );
}

function PageShell(props: RouteContext) {
  return <Outlet context={props} />;
}

function useRouteCtx(): RouteContext {
  return useOutletContext<RouteContext>();
}

// ─── Pages ─────────────────────────────────────────────────────────────────

function AllBlocksPage() {
  const ctx = useRouteCtx();
  if (ctx.viewMode === "graph") {
    return (
      <GraphView
        currentCollection={undefined}
        vaultPath={ctx.vaultPath}
        thumbsRootPath={ctx.thumbsRootPath}
        loadedBlocks={ctx.blocks}
        thumbVersions={ctx.thumbVersions}
        graphPreferences={ctx.graphPreferences}
        collectionEntry={ctx.graphCollectionEntry}
        hoverPreviewFrozen={ctx.hoverPreviewFrozen}
        selectedSlug={ctx.selectedBlockSlug}
        detailOpen={ctx.detailOpen}
        onOpenBlock={ctx.onOpenBlock}
        onOpenCardMenu={ctx.onOpenCardMenu}
        onNavigateCollection={ctx.onNavigateCollection}
        onRenameCollection={ctx.onRenameCollection}
        onCheckCollectionName={ctx.onCheckCollectionName}
        onDeleteCollection={ctx.onDeleteCollection}
        acceptSnapshotRevision={ctx.acceptGraphRevision}
      />
    );
  }
  return <Grid {...ctx} blocks={ctx.blocks} />;
}

/** One author's cards: always a grid, no graph is drawn for them
 *  (SPEC_ELEMENT_ASSOCIATIONS.md, «Лента автора»). */
function AuthorPage() {
  const ctx = useRouteCtx();
  return <Grid {...ctx} blocks={ctx.blocks} />;
}

function ChannelPage() {
  const ctx = useRouteCtx();
  if (ctx.viewMode === "graph") {
    return (
      <GraphView
        currentCollection={ctx.currentTag}
        vaultPath={ctx.vaultPath}
        thumbsRootPath={ctx.thumbsRootPath}
        loadedBlocks={ctx.blocks}
        thumbVersions={ctx.thumbVersions}
        graphPreferences={ctx.graphPreferences}
        collectionEntry={ctx.graphCollectionEntry}
        hoverPreviewFrozen={ctx.hoverPreviewFrozen}
        selectedSlug={ctx.selectedBlockSlug}
        detailOpen={ctx.detailOpen}
        onOpenBlock={ctx.onOpenBlock}
        onOpenCardMenu={ctx.onOpenCardMenu}
        onNavigateCollection={ctx.onNavigateCollection}
        onRenameCollection={ctx.onRenameCollection}
        onCheckCollectionName={ctx.onCheckCollectionName}
        onDeleteCollection={ctx.onDeleteCollection}
        acceptSnapshotRevision={ctx.acceptGraphRevision}
      />
    );
  }
  return <Grid {...ctx} blocks={ctx.blocks} />;
}
