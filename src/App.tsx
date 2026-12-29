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
  type ReactNode,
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
import { AppSettingsButton } from "@/components/AppSettingsButton";
import { Button } from "@/components/ui/button";
import { ChromeRow, ChromeShell } from "@/components/ChromeRow";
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
} from "@dnd-kit/core";
import {
  tagRowDropAnimation,
  TAG_ROW_OVERLAY_MODIFIERS,
} from "@/lib/tagRowDragOverlay";
import { DRAG_LIFT_BY_CORNER, LIFTED_OVERLAY_MODIFIERS, POINT_OVERLAY_MODIFIERS, dragLiftOf, followDragPointer, type DragLift } from "@/lib/pointDragOverlay";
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
import { reconcileElements } from "@/lib/elementIdentity";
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
import { topRowElement, topRowShowsPlace, type TopRowElementView } from "@/lib/topRowPath";
import { createValueStore, sameEntries } from "@/lib/valueStore";
import { SeenElementView, TopRowsSeen, seenElementViewOf, type ElementHandover } from "@/components/SeenElementView";
import { ELEMENT_VIEW_STORAGE_KEY, PEEK_WIDTH_STORAGE_KEY, getElementView, offersPeekCollapse, openElementView, reloadElementView, reloadPeekWidth, setElementView, type ElementView } from "@/lib/elementView";
import { ELEMENT_PEEK_PREPARE_MAX_MS, lastPeekInput, peekAreaHoldsWindow, peekOpeningFrom, type ElementPeekExit } from "@/lib/elementPeek";
import { listenPeekInput } from "@/lib/elementPeekSource";
import { nativeMenuCommandIsKey, noteNativeMenuCommand, notePointerCommand } from "@/lib/motionInput";
import { cn } from "@/lib/utils";
import { commandById, commandPressed } from "@/lib/commandRegistry";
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
  getFeedDisplay,
  isFeedDisplayKey,
  reloadFeedDisplay,
  showFeedDisplayOf,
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
  ELEMENT_RADIUS_STORAGE_KEY,
  applyElementRadius,
  getStoredElementRadius,
} from "@/lib/elementRadius";
import {
  useNativeWindowChromeSurface,
  type NativeWindowChromeSurfaceToken,
} from "@/lib/nativeWindowChromeSurface";
import { Input } from "@/components/ui/input";
import { ElementPointMenuHost, type ElementPointMenuHandle } from "@/components/ElementHoverMenu";
import type { ChromeNameFieldHandle } from "@/components/ChromeNameField";
import { afterMenuCloses } from "@/lib/openMenus";
import { MainSecondaryTopBar } from "@/components/MainSecondaryChrome";
import { ElementPeek, ElementPeekArea, ElementPeekPlate, type ElementPeekOpening } from "@/components/ElementPeek";
import { DetailView, loadDetail, useDetailPreload } from "@/components/DetailView";
import {
  keyPlace,
  type BarOffers,
  type CommandAct,
  type KeyboardPlace,
} from "@/lib/barCommands";
import { BottomBarEntries } from "@/components/BottomBarEntries";
import { isPanelButton, isPanelRowItem } from "@/lib/detailPanelRows";

/** The backend's word that the picture dragged in this page left its window
 *  as its file: AppKit's session carries it now (`MEDIA_FILE_DRAG_OUT_EVENT`
 *  in `src-tauri/src/tabs/file_drag.rs`; SPEC_MEDIA_ASSET_ACTIONS.md,
 *  «Медиа наружу»). */
const MEDIA_FILE_DRAG_OUT_EVENT = "media-file-drag-out";

function baseRelatedNoteSlug(target: string): string {
  return target.split("#", 1)[0] ?? target;
}

/// The part of a note's link after its first `#` (`Heading`, `A#B`,
/// `^id`): the place the opened element scrolls to (SPEC_READING_MODE.md,
/// Ч11.8).
function relatedNoteSubpath(target: string): string | null {
  const hash = target.indexOf("#");
  if (hash === -1) return null;
  const subpath = target.slice(hash + 1).trim();
  return subpath || null;
}

function elementMarkdownPath(vaultPath: string, slug: string): string {
  return `${vaultPath.replace(/\/+$/, "")}/${slug.replace(/^\/+/, "")}.md`;
}

function historyDirectionForShortcut(e: KeyboardEvent): -1 | 1 | null {
  if (commandPressed("history-back", e)) return -1;
  if (commandPressed("history-forward", e)) return 1;
  return null;
}

/// How long a preview for an element the feed has not loaded yet is remembered:
/// long enough to cover a feed read in flight, short enough that elements paged
/// in much later, read after their preview, are not read twice.
const UNSEEN_PREVIEW_WINDOW_MS = 10_000;
const UNSEEN_PREVIEW_LIMIT = 500;

function rememberUnseenPreview(unseen: Map<string, number>, slug: string, now: number) {
  unseen.delete(slug);
  unseen.set(slug, now);
  // A cold-start sweep reports previews for elements far off screen: keep the
  // newest few hundred, the only ones a read in flight can bring.
  while (unseen.size > UNSEEN_PREVIEW_LIMIT) {
    const oldest = unseen.keys().next().value;
    if (oldest === undefined) break;
    unseen.delete(oldest);
  }
}

const BATCH_TAG_REFRESH_DELAY_MS = 750;
/// How long a refresh waits for more of a burst of outside writes (the
/// watcher's per-file news, a sync pass) before it reads: one read for the
/// burst instead of one per file. News of a committed change does not wait.
const REFRESH_BURST_DEBOUNCE_MS = 2000;
function fetchGridElements(
  place: TabLocation,
  // The element the page comes after: the last element of the list on screen, or
  // none for the feed's first elements (SPEC_STORAGE.md, «Страница ленты по
  // ключу»). Its place in the order is its `saved_at` and `slug`.
  after: LightElement | null,
  limit: number,
  // The feed's order, as chosen in the Display panel (SPEC_FEED_DISPLAY.md, Д8).
  order: FeedOrder,
  // Why the page reads, for the read's line in `Mine.log`.
  reason: FeedReadReason,
) {
  const token = after === null ? null : { saved_at: after.saved_at, slug: after.slug };
  return listGridElements(place, token, limit, order, reason);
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
  ElementFolderMovedPayload,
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
  ScreenPoint,
  ScreenRect,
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
  firstElementMarkerPending,
  completeFirstElementMarker,
  spaceOnboardingPending,
  openVault,
  selectVault,
  startVaultSync,
  recordStartupMilestone,
  type StartupMilestone,
  startStartupMaintenance,
  listGridElements,
  readFeedChanges,
  listTaxonomySnapshot,
  createChannel,
  createUntitledChannel,
  deleteChannel,
  moveCollection,
  renameChannel,
  checkCollectionName,
  renameElementFile,
  checkElementRename,
  prepareDeleteElement,
  prepareDeleteElements,
  addTag,
  removeTag,
  setElementsMembership,
  isCollectionNotFound,
  deleteElement,
  deleteElements,
  mergeElements,
  getElement,
  createMediaAssetElement,
  renameMediaAsset,
  deleteMediaAsset,
  deleteSourceVideo,
  removeMediaAssetFromElement,
  extractTextSelection,
  deleteTextSelection,
  sweepVaultThumbnails,
  openSettingsWindow,
  clipperExtensionFolder,
  readClipboardPayload,
  getTabBootstrap,
  activateAdjacentTab,
  openPlace,
  openPlaces,
  reportTabHistory,
  reportTabView,
  tabElementPainted,
  tabPainted,
  setWindowSidebar,
  newTab,
  answerElementTabs,
  elementDropLands,
  openDroppedElements,
  reportElementAction,
} from "@/lib/commands";
import { ArticleAudioGatewayProvider } from "@/lib/articleAudioGateway";
import { scheduleAfterNextPaint, whenElementsRendered } from "@/lib/startup";
import { desktopArticleAudioGateway } from "@/lib/articleAudioDesktopGateway";
import { ARTICLE_AUDIO_ENABLED } from "@/lib/featureFlags";
import {
  isSidebarThumbnailDragId,
  lightElementFromIndexed,
  openCollectionDropId,
  resolveElementDragElements,
  resolveElementDragSlugs,
  uniqueDragSlugs,
  type ElementDragData,
} from "@/lib/elementDrag";
import { sidebarPointerWithin } from "@/lib/sidebarDndCollision";
import {
  clearActiveMineTextSelectionDragPayload,
  getActiveMineTextSelectionDragPayload,
  type MineTextSelectionDragPayload,
} from "@/lib/textSelectionDrag";
import { followNoteRename, isNoteHeldForEditing, noteMissingFromIndex } from "@/lib/noteEditSessions";
import { ELEMENT_FOLDER_MOVED_EVENT, followElementFolder } from "@/lib/elementFolderMove";
import { LEGACY_ELEMENTS_DIR } from "@/lib/legacyNames";
import { useSidebarResize } from "@/hooks/useSidebarResize";
import { useSidebarOverlay } from "@/hooks/useSidebarOverlay";
import { useSidebarKeyboardFocus, type FeedKeyboardFocus } from "@/hooks/useSidebarKeyboardFocus";
import { MOVED_BY_KEY_STATE, focusOpenElementRoot, sidebarEnterLabel } from "@/lib/sidebarKeyboardFocus";
import { useTopRowWrap } from "@/hooks/useTopRowWrap";
import { useThumbnailUpgrade } from "@/hooks/useThumbnailUpgrade";
import { useChannelPreviewsEvents } from "@/hooks/useChannelPreviewsEvents";
import { useChromeDragGesture } from "@/hooks/useChromeDragGesture";
import { cancelLibraryDrag, useRightPressCancelsDrag, useStaleDragRecovery } from "@/hooks/useStaleDragRecovery";
import { useProjectionRevisionOwner } from "@/hooks/useProjectionRevisionOwner";
import { useCommandOverrides } from "@/hooks/useCommandOverrides";
import { VaultPicker } from "@/components/VaultPicker";
import { SpaceUnavailable } from "@/components/SpaceUnavailable";
import { CloudRecommendation } from "@/components/CloudRecommendation";
import { FirstElementMarkerNotice } from "@/components/FirstElementMarker";
import { EditRecoveryNotice } from "@/components/EditRecoveryNotice";
import { NotificationAnchor, NoticePanel } from "@/components/NoticePanel";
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
import { PreviewsPendingContext } from "@/lib/elementPreviewState";
import { VaultSwitcher } from "@/components/VaultSwitcher";
import { TopCollectionSwitcher } from "@/components/TopCollectionSwitcher";
import { Sidebar, SidebarTagRowDragPreview } from "@/components/Sidebar";
import { FadeScrollRow } from "@/components/FadeScrollRow";
import { SidebarOverlay } from "@/components/SidebarOverlay";
import { SidebarResizeHandle } from "@/components/SidebarResizeHandle";
import { VaultConflictsNotice } from "@/components/VaultConflictsNotice";
import { Grid } from "@/components/Grid";
import { GraphView } from "@/components/GraphView";
import { DRAG_STACK_DEPTH, DragElementStackPreview } from "@/components/FeedElement";
import { applyTheme, getStoredTheme, THEME_STORAGE_KEY } from "@/lib/themeMode";
import { MOTION_LEVEL_STORAGE_KEY, reloadMotionLevel, roleMs, type MotionOptions } from "@/lib/motion";
import { lastInputIsKey } from "@/lib/motionInput";
import {
  useHeldPastImagePreview,
  useImagePreviewCommands,
  type PreviewCommandInput,
} from "@/hooks/useImagePreviewCommands";
import { flipWindowButtonStyleHere } from "@/lib/buttonStyle";
import { TOOLBAR_BUTTONS_STORAGE_KEY, reloadToolbarButtons } from "@/lib/toolbarButtons";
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
import { RenameElementDialog } from "@/components/RenameElementDialog";
import { SearchOverlay } from "@/components/SearchOverlay";
import { DeleteElementDialog } from "@/components/DeleteElementDialog";
import { OpenElementTabsDialog } from "@/components/OpenElementTabsDialog";
import { SidebarSearchDropTarget } from "@/components/SidebarSearchDropTarget";
import { useLandingTarget } from "@/hooks/useLandingTarget";
import { useElementDragAcrossWindows, type ElementDragAcrossInput } from "@/hooks/useElementDragAcrossWindows";
import { OpenElementElsewhereContext, OpenElementsElsewhereContext, type OpenPlace } from "@/lib/openPlace";
import { copyHere, refreshOtherSpaces } from "@/lib/spaceCopy";
import {
  ELEMENT_DRAG_DROP_EVENT,
  ELEMENT_DRAG_OVER_EVENT,
  ELEMENT_TABS_CONFIRM_EVENT,
  dropPlaceAt,
  dropTargetAt,
  sameDropWord,
  type DropWord,
} from "@/lib/remoteElementDrop";
import { NO_DRAG_TARGET, collectionsOfAll, dragActionAt, sameDragTarget, type DragTarget } from "@/lib/dragAction";
import { reportElements } from "@/lib/elementReports";
import { ignoreDropClick, ignoreReleaseClick, takeReleaseClick } from "@/lib/cancelledDragClick";
import { PageDrag, type PageDrop, type PageLeaving } from "@/lib/pageDrag";
import { dragLandingMs } from "@/lib/dragLanding";
import { PageDragView, type DragHand } from "@/components/DragView";
import { outsideLook } from "@/lib/outsidePreviewSource";
import { asksBeforeOpening, elementTabsOrder } from "@/lib/elementTabDrop";
import { logMergeTiming } from "@/lib/mergeTiming";
import { DeleteKeptMediaNotice, keptOfferedMedia } from "@/components/DeleteWindowParts";
import type { DeleteSelectionAction } from "@/components/DeleteSelectedElementsDialog";
import {
  ImagePreviewOverlay,
  type ImagePreviewRequest,
} from "@/components/ImagePreviewOverlay";
import { COPY_PATH_FAILED_TITLE, copyTextToClipboard } from "@/lib/clipboard";
import { setCollectionMemberships } from "@/lib/collectionHover";
import { hearEditMenu } from "@/lib/editMenu";



const DropZone = lazy(async () => {
  const mod = await import("@/components/DropZone");
  return { default: mod.DropZone };
});


const GRID_PAGE_SIZE = 200;
/// A page with no end: Select All reads what is left of the feed at once.
const REST_OF_FEED = Number.MAX_SAFE_INTEGER;
/// Delays before each automatic read after a failed feed read: the route's
/// re-read and the next page each spend their own run of them. The number of
/// entries bounds the retries: a store that keeps failing leaves its error on
/// screen instead of being polled forever (SPEC_AUDIT_FIXES.md, Г4.1, Д1.4).
const FEED_READ_RETRY_DELAYS_MS = [1_000, 4_000, 15_000] as const;
/// The open element standing as the full page: the right part's box below
/// the page's rows, as `ElementPeekArea` reads it (SPEC_ELEMENT_PEEK.md,
/// О17).
const FULL_PAGE_BODY_STYLE = { marginTop: "var(--element-peek-full-top)" } as CSSProperties;
/// How many further feed pages a restored tab reads to find the element it was
/// scrolled to before it starts at the top instead (SPEC_TABS.md, В40):
/// GRID_PAGE_SIZE elements each.
const SCROLL_RESTORE_PAGE_LIMIT = 25;
/// `vault-changed`. A command's news names what it renamed (SPEC_TABS.md,
/// В17); the watcher's names nothing, and a preview pass's carries
/// `preview_only` and no renames at all.
type VaultChangedEvent = Omit<VaultChangedPayload, "renames" | "elements"> & {
  renames?: SpaceRename[];
  /** The elements a command changed; absent or `null` when they are not known. */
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

interface ElementAddedEvent {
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
/** The page's commands the global keydown handler runs through a ref. */
interface PageCommands {
  newCollectionAction(at: KeyboardPlace): CommandAct | null;
  switchSpaceAction(at: KeyboardPlace): CommandAct | null;
  elementMenuAction(at: KeyboardPlace): CommandAct | null;
}

/** What the outside window draws of elements let go here goes into `into`, or
 *  fades where it is (SPEC_DRAG_ACTIONS.md, ДП25). */
function landElements(into: ScreenRect | null): void {
  elementDropLands(into).catch((error: unknown) => logTabBarFailure("name where the dropped elements go", error));
}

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
  | { type: "element"; slug: string }
  | { type: "elements"; slugs: string[] }
  | { type: "media_asset"; payload: MediaAssetDragPayload }
  | { type: "text_selection"; payload: MineTextSelectionDragPayload };

interface ElementRemovedEvent {
  slug: string;
  tags: string[];
}

interface ElementRenamedEvent {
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
      // Read while the space opens; a failure is told by the reopening.
      if (bootstrap.view.open_element) loadDetail().catch(() => {});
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

  // The place the route shows: Everything, a collection or an author's elements
  // (SPEC_ELEMENT_ASSOCIATIONS.md, «Лента автора»). `currentTag` is the
  // collection, if the place is one; reads, caches and history go by place.
  const currentLocation = useMemo(() => tabLocationFromPath(location.pathname), [location.pathname]);
  const currentPlaceKey = placeKey(currentLocation);
  // The restored place reached the route. The router hears the navigation
  // above in a transition, which can land after the space is open: in a new
  // tab of an open window (⌘-click) it did, the first reads went to
  // Everything, and the element restored over it closed when the place
  // landed (SPEC_TABS.md, В40; user's report of 02.12.2026). The first reads,
  // and so the open element and the scroll after them, wait for the place.
  // Any move of the route counts: the first one is this navigation.
  const [placeLanded, setPlaceLanded] = useState(() => (
    restoreView === null
    || restoreView.location.kind === "everything"
    || placeKey(restoreView.location) === currentPlaceKey
  ));
  const placeAtMountRef = useRef(currentPlaceKey);
  useEffect(() => {
    if (!placeLanded && currentPlaceKey !== placeAtMountRef.current) setPlaceLanded(true);
  }, [currentPlaceKey, placeLanded]);
  const currentTag = locationCollection(currentLocation);
  // An author's feed is a grid: no graph is drawn for it, and the tab keeps
  // its own mode for the places that have one.
  const onAuthorPlace = currentLocation.kind === "author";

  const [elements, setElements] = useState<LightElement[]>([]);
  // Elements whose action menu is open. While a menu is open its element stays in the
  // feed even if an edit made it fail the current collection filter — the write
  // already happened, only the reflow waits, so the menu does not slide out from
  // under the pointer halfway through a gesture.
  const [heldSlugs, setHeldSlugs] = useState<ReadonlySet<string>>(() => new Set());
  const heldSlugsRef = useRef(heldSlugs);
  heldSlugsRef.current = heldSlugs;
  // Per-slug feed thumbnail cache-buster. A `thumb:updated` event bumps the
  // affected slug so its mounted element re-renders and refetches the regenerated
  // poster/thumbnail (see Grid `thumbVersions`), without invalidating the route
  // cache or refetching the whole scrolled range through IPC.
  const [feedThumbVersions, setFeedThumbVersions] = useState<Map<string, number>>(
    () => new Map(),
  );
  const [totalElements, setTotalElements] = useState(0);
  const [gridSnapshotIdentity, setGridSnapshotIdentity] = useState<{
    routeKey: string;
    generation: number;
  } | null>(null);
  const [hasMoreElements, setHasMoreElements] = useState(false);
  const [loadingMoreElements, setLoadingMoreElements] = useState(false);
  // The id of the latest route load whose answer is on screen. Paging continues
  // the list on screen, so it waits while a newer load is in flight: an offset
  // taken from the previous list (another order, a longer or shorter range)
  // skips or repeats a page (SPEC_FEED_DISPLAY.md, Д8; SPEC_AUDIT_FIXES.md,
  // В5.1). State rather than a ref: applying a load hands the feed a new
  // `loadMoreElements`, so a request refused while the load was in flight is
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
  // The graph's Display panel changes it, on this page or in another tab
  // (SPEC_GRAPH_VIEW.md, «Панель графа»).
  const graphPreferences = useGraphPreferences();
  // Where a collection the graph on screen does not hold enters it, chosen
  // in the same panel (SPEC_GRAPH_VIEW.md, ВК1–ВК8).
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
  // The bar as a DOM node the notice corner follows: it mounts after the
  // page's first commit (the space opens first), and an effect that read the
  // ref once found no bar and never looked again, so notices covered the bar
  // (live case of 14.10.2026).
  const [bottomBarNode, setBottomBarNode] = useState<HTMLDivElement | null>(null);
  const attachBottomBar = useCallback((node: HTMLDivElement | null) => {
    bottomBarRef.current = node;
    setBottomBarNode(node);
  }, []);
  // Read by the bar's entries alone (BottomBarEntries): a new set renders
  // them and not the page.
  const [hiddenBarEntries] = useState(() => createValueStore<ReadonlySet<string>>(new Set(), sameEntries));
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
      hiddenBarEntries.set(new Set());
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

    hiddenBarEntries.set(hidden);
  }, [hiddenBarEntries]);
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
  // Whether the feed holds a selection: the top row's selection commands and
  // the bar's narrowing to them read it. The feed reports it and takes it back
  // when it goes; the setter is never swapped.
  const [hasSelection, setHasSelection] = useState(false);
  const [renamingElement, setRenamingElement] = useState<LightElement | IndexedElement | null>(null);
  const [selectedElement, setSelectedElement] = useState<LightElement | IndexedElement | null>(null);
  const selectedElementRef = useRef(selectedElement);
  selectedElementRef.current = selectedElement;
  // SPEC_ELEMENT_PEEK.md, О1, О9, О16: the «Open elements in» the open element
  // stands by, Full page or Peek: the one chosen when it opened, or the one
  // its own button chose since; whether the right part holds the window.
  // From them the view it stands in (`openElementView`); how its window's
  // latest opening began, and how the window goes when it closes.
  const [detailElementView, setDetailElementView] = useState<ElementView>("full");
  const detailElementViewRef = useRef(detailElementView);
  detailElementViewRef.current = detailElementView;
  // Whether the right part holds the window, heard always (true until it
  // tells its width, as before the rule); the open element's view follows it
  // while the element is open and keeps it while the element leaves (О16).
  const peekAreaHoldsRef = useRef(true);
  const [detailAreaHolds, setDetailAreaHolds] = useState(true);
  const detailViewInputs = { chosen: detailElementView, areaHolds: detailAreaHolds };
  const detailView = openElementView(detailViewInputs);
  const detailViewRef = useRef(detailView);
  detailViewRef.current = detailView;
  const [peekOpening, setPeekOpening] = useState<ElementPeekOpening | null>(null);
  const [peekExit, setPeekExit] = useState<ElementPeekExit>("return");
  // SPEC_ELEMENT_PEEK.md, О17: the open element changes frames between its
  // window and the full page, one element all the way. On the way to the full
  // page (`toFull`) it is seen in its window until the window lies on the full
  // page's place and gives way; back to the window (`toWindow`) it is seen as
  // the full page until the window stands on that place, in the same task.
  // The top rows show the view the element is seen in. The page does not
  // read it: the parts that show it do, so the frame the way ends in renders
  // them and not the page (src/components/SeenElementView.tsx).
  const [elementHandover] = useState(() => createValueStore<ElementHandover>(null));
  const peekOpeningSequenceRef = useRef(0);
  // The right part the element's window stands over (SPEC_ELEMENT_PEEK.md, О3).
  const peekAreaRef = useRef<HTMLDivElement>(null);
  // With the window the chosen view, the open element's module is loaded after
  // the first frame, before any element opens (О12).
  // The open element's parts of the build load after the first elements, whatever
  // view the element opens in (SPEC_READING_MODE.md, Ч0.6).
  useDetailPreload();
  // The element menu at a point (the graph's elements, the sidebar's thumbnails):
  // opened through its host's handle, in the menu panel or on the page
  // (SPEC_MENU_WINDOW.md, МО41).
  const elementPointMenuRef = useRef<ElementPointMenuHandle>(null);
  const [elementPointMenuOpen, setElementPointMenuOpen] = useState(false);
  const [selectedElementAnchor, setSelectedElementAnchor] = useState<string | null>(null);
  const [selectedElementTags, setSelectedElementTags] = useState<string[]>([]);
  const [deleteTargetSlug, setDeleteTargetSlug] = useState<string | null>(null);
  const [deletePlan, setDeletePlan] = useState<DeleteElementPlan | null>(null);
  const [deletePlanError, setDeletePlanError] = useState<string | null>(null);
  // Files the delete window offered that the deletion left: another note
  // uses them, as the notes on disk showed.
  const [deleteKeptMedia, setDeleteKeptMedia] = useState<DeleteElementMedia[] | null>(null);
  // Why this tab's `Delete element?` deleted nothing: its window had closed
  // on the press, so the failure is a notice (DESIGN_SYSTEM.md, «Сбой после
  // закрытия окна»).
  const [deleteElementError, setDeleteElementError] = useState<string | null>(null);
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
  const [closingDetailElement, setClosingDetailElement] = useState<LightElement | IndexedElement | null>(null);
  // The closing element stood as the full page: it stays drawn, dissolving,
  // while the top rows fade (В1, Р3); a window leaves by its own motion.
  const [closingDetailFullPage, setClosingDetailFullPage] = useState(false);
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
  /// The elements the DragOverlay draws. Empty for a moment when the drag began
  /// on a sidebar thumbnail whose element is not in the feed: it is being read.
  const [activeDragElements, setActiveDragElements] = useState<LightElement[]>([]);
  /// An element is being dragged, from its first frame: the sidebar takes the drop
  /// before the element a thumbnail carries has been read (SPEC_FRONTEND.md,
  /// «Перетаскивание миниатюры»).
  const [elementDragActive, setElementDragActive] = useState(false);
  /// The element an element drag took hold of: its title names the tab it would
  /// become over the tab bar (SPEC_TABS.md, В86).
  const [elementDragSlug, setElementDragSlug] = useState<string | null>(null);
  /// Every element the drag holds, and the page's count of its element drags: the
  /// backend follows each past the window (SPEC_OUTSIDE_WINDOW.md, ПК8).
  const [elementDragSlugs, setElementDragSlugs] = useState<string[]>([]);
  const [elementDragNumber, setElementDragNumber] = useState(0);
  /// Where the drag's button went down, and the collection whose sidebar row a
  /// thumbnail was taken from.
  const [elementDragPress, setElementDragPress] = useState<ScreenPoint>({ x: 0, y: 0 });
  const [elementDragSourceTag, setElementDragSourceTag] = useState<string | undefined>(undefined);
  /// How what is dragged was lifted: an element of the feed as it stands there,
  /// anything else by its corner (SPEC_DRAG_ACTIONS.md, ДП1).
  const [dragLift, setDragLift] = useState<DragLift>(DRAG_LIFT_BY_CORNER);
  /// What a drop on this page would do, from the drag's press to its drop: the
  /// caption shows it and the drop does it (SPEC_DRAG_ACTIONS.md, ДП11).
  const [pageDrag] = useState(() => new PageDrag());
  /// Counts element drags, so an element read that lands after its drag ended draws
  /// nothing.
  const elementDragSequenceRef = useRef(0);
  const [activeDragTag, setActiveDragTag] = useState<string | null>(null);
  /// Which dressing the DragOverlay wears. Set on drag start and deliberately
  /// NOT reset on drag end: the drop animation outlives the drag state, and
  /// swapping modifiers or dropAnimation mid-flight would cancel it.
  const [overlayDressing, setOverlayDressing] = useState<"row" | "point">("point");
  /// Collection order produced by a drop, shown until the reload confirms it.
  const [pendingTagOrder, setPendingTagOrder] = useState<string[] | null>(null);
  /// How what the page drew went once let go (SPEC_DRAG_ACTIONS.md, ДП22):
  /// `null`, at once. It outlives the drag state like the dressing.
  const [pageLeaving, setPageLeaving] = useState<PageLeaving | null>(null);
  const dragHandRef = useRef<DragHand | null>(null);
  /// The hand of the view on its way out stays with it when the next one comes.
  const holdDragHand = useCallback((hand: DragHand | null) => {
    if (hand !== null) dragHandRef.current = hand;
  }, []);
  const [activeDragMediaAsset, setActiveDragMediaAsset] = useState<MediaAssetDragPreview | null>(null);
  /// The dragged picture left the window as its file: AppKit's session draws
  /// it now, and this page's drag takes nothing (SPEC_MEDIA_ASSET_ACTIONS.md,
  /// «Медиа наружу»).
  const [mediaFileOut, setMediaFileOut] = useState(false);
  const mediaFileOutRef = useRef(false);
  const [activeDragTextSelection, setActiveDragTextSelection] = useState<TextSelectionDragPreview | null>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const sidebarSearchInputRef = useRef<HTMLInputElement>(null);
  const lastSidebarSearchFocusSequenceRef = useRef(0);
  // The places of this page the window is dragged by (SPEC_TABS.md, В88):
  // the top row, the sidebar's filter row over the feed, the bottom bar and
  // the header of the open element's window.
  const topRowWindowDrag = useChromeDragGesture();
  const overlayRowWindowDrag = useChromeDragGesture();
  const bottomBarWindowDrag = useChromeDragGesture();
  const openingRowWindowDrag = useChromeDragGesture();
  const [detailMenuOpenRequestSequence, setDetailMenuOpenRequestSequence] = useState(0);
  const [detailChromeEntered, setDetailChromeEntered] = useState(false);
  // A key opened or closed the open element: its top rows land at once at every
  // level (SPEC_MOTION_LEVELS.md, УД4, В1). Held until they stand, then
  // dropped, so the pointer's own motions in the rows keep the level. Read by
  // the top rows alone (TopRowsSeen), which drop it.
  const [topRowsByKey] = useState(() => createValueStore(false));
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
  const elementsRef = useRef(elements);
  elementsRef.current = elements;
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
  // Keep Downloaded element re-evaluates on it.
  const [cloudAdviceToken, setCloudAdviceToken] = useState(0);
  // The first index counted out loud (О13); null once the pass lands.
  const [syncProgress, setSyncProgress] = useState<IndexingCount | null>(null);
  // The full preview pass that follows the index, from the moment it is
  // queued until the backend says none is left; its count is null until the
  // pass has counted its elements.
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
  // The first saved element's slug, while its one-time marker is on screen (О19).
  // Only the lead tab marks it: one marker for the space, not one per tab.
  const [firstElementSlug, setFirstElementSlug] = useState<string | null>(null);
  const firstElementPendingRef = useRef(false);
  useEffect(() => {
    firstElementPendingRef.current = false;
    setFirstElementSlug(null);
    firstElementMarkerPending()
      .then((pending) => {
        firstElementPendingRef.current = pending;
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
  const renderedDragElements = useMemo(() => {
    const current = new Map(elements.map((element) => [element.slug, element]));
    return activeDragElements.map((element) => current.get(element.slug) ?? element);
  }, [activeDragElements, elements]);

  const routeKeyFor = useCallback((place: TabLocation) => placeKey(place), []);

  const cancelPendingDetailClose = useCallback(() => {
    if (detailCloseTimerRef.current !== null) {
      window.clearTimeout(detailCloseTimerRef.current);
      detailCloseTimerRef.current = null;
    }
    setDetailChromeClosing(false);
    setClosingDetailElement(null);
    setClosingDetailFullPage(false);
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

  const openDetailElement = useCallback((
    element: LightElement | IndexedElement,
    anchor: string | null = null,
    restored = false,
  ) => {
    // An element opening while none is open takes the view chosen now; one that
    // replaces an open element keeps the open element's view (SPEC_ELEMENT_PEEK.md,
    // О1, О2). What opened it decides how its window comes (О10).
    if (selectedElementRef.current === null) {
      // ↵ in the feed or in the search: the top rows come at once (В1).
      topRowsByKey.set(lastInputIsKey());
      const view = getElementView();
      setDetailElementView(view);
      setDetailAreaHolds(peekAreaHoldsRef.current);
      setPeekExit("return");
      if (view === "peek") {
        peekOpeningSequenceRef.current += 1;
        setPeekOpening({
          sequence: peekOpeningSequenceRef.current,
          slug: element.slug,
          from: peekOpeningFrom(lastPeekInput(), element.slug, performance.now()),
          restored,
        });
      }
    }
    cancelPendingDetailClose();
    elementPointMenuRef.current?.close();
    setSelectedElementAnchor(anchor);
    setSelectedElement(element);
  }, [cancelPendingDetailClose, topRowsByKey]);

  const openElementActionsMenu = useCallback((
    element: LightElement | IndexedElement,
    point: { x: number; y: number },
  ) => {
    elementPointMenuRef.current?.open(element, point);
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
    // Preserve object identity for elements whose content did not change so a
    // no-op refresh does not invalidate the grid's downstream memos or remount
    // any elements.
    setElements((prev) => reconcileElements(prev, grid.elements, heldSlugsRef.current));
    setGridSnapshotIdentity({ routeKey, generation: grid.generation });
    setTotalElements(grid.total_elements);
    setHasMoreElements(grid.has_more);
    setLoadingMoreElements(false);
    return true;
  }, [projectionRevisionOwner, routeKeyFor]);

  const invalidateRouteSnapshots = useCallback(() => {
    routeSnapshotCacheRef.current.clear();
    warmRoutePageBufferRef.current.clear();
    lastRevalidatedRouteKeyRef.current = null;
  }, []);
  /// The lists kept for other places may hold changed elements as they were.
  /// The list on screen is not read anew, so its warmed page stays warmed:
  /// a partial read asks for no further page.
  const dropCachedRoutes = useCallback(() => {
    routeSnapshotCacheRef.current.clear();
  }, []);

  // The page's partial reads: the elements a command, news of the space, a
  // ready preview or a closed element menu named are read alone and put into
  // the list, instead of the feed being read again from its first element
  // (SPEC_FRONTEND.md, «Обновление ленты»). One queue for the page's life.
  const feedPatchQueueRef = useRef<FeedPatchQueue | null>(null);
  const hasMoreElementsRef = useRef(hasMoreElements);
  hasMoreElementsRef.current = hasMoreElements;
  // Set below, where the feed's full read is defined.
  const readFeedInFullRef = useRef<(reason: FeedReadReason) => Promise<unknown>>(() => Promise.resolve());
  const patchFeed = useCallback(async ({ elements, reason, superseded }: FeedPatchRequest): Promise<FeedPatchOutcome> => {
    const path = vaultPathRef.current;
    const place = currentLocationRef.current;
    const routeKey = placeKey(place);
    const shown = shownListRef.current;
    // The list on screen is not this place's: only its own read brings it.
    if (path === null || shown === null || shown.routeKey !== routeKey) return "full";
    const order = shown.order;
    const list = elementsRef.current;
    // More elements named than the list holds: a full read reads fewer rows.
    if (elements.length > list.length) return "full";
    const named = new Set(elements);
    const end = feedPatchEnd(list, named, hasMoreElementsRef.current);
    // Every element of the list is named and the feed has more: where the list
    // ends cannot be told.
    if (end === undefined) return "full";
    const patch = await readFeedChanges(path, place, order, elements, end, reason);
    if (
      superseded()
      || patch.path !== path
      || vaultPathRef.current !== path
      || currentPlaceKeyRef.current !== routeKey
      || shownListRef.current?.order !== order
    ) {
      // The answer is another space's, place's or order's, or a full read
      // that began meanwhile holds these elements.
      return "applied";
    }
    if (elementsRef.current !== list) {
      // The list changed while the answer was on its way (a page came): the
      // answer was read for the list as it was. The elements are read again.
      feedPatchQueueRef.current?.note(elements, reason);
      return "applied";
    }
    if (patch.range_lost) return "full";
    const patched = applyFeedPatch(list, named, patch.rows);
    if (patched === null || !projectionRevisionOwner.accept("grid", patch.generation)) return "full";
    gridGenerationRef.current = patch.generation;
    dropCachedRoutes();
    // Unchanged elements keep their objects, and an element whose menu is open
    // stays where it is, as after a full read.
    setElements((current) => (
      current === list ? reconcileElements(current, patched, heldSlugsRef.current) : current
    ));
    setGridSnapshotIdentity({ routeKey, generation: patch.generation });
    setTotalElements(patch.total_elements);
    setHasMoreElements(patch.has_more);
    if (feedPatchAnnounces(reason)) window.dispatchEvent(new Event("vault-refreshed"));
    return "applied";
  }, [dropCachedRoutes, projectionRevisionOwner]);
  const patchFeedRef = useRef(patchFeed);
  patchFeedRef.current = patchFeed;
  useEffect(() => {
    const queue = createFeedPatchQueue({
      patch: (request) => patchFeedRef.current(request),
      readInFull: (reason) => readFeedInFullRef.current(reason),
      onError: (error) => console.error("Failed to read the changed elements:", error),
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

  // A preview that lands before the feed holds its element: the feed read that
  // brings the element may have started before the preview was written, and
  // would leave the element on its provisional shape until the next full read.
  // Remembered briefly, re-read on arrival.
  const unseenPreviewSlugsRef = useRef(new Map<string, number>());
  useEffect(() => {
    unseenPreviewSlugsRef.current.clear();
  }, [vaultPath]);

  // An element whose preview landed before it did gets its row read again.
  useEffect(() => {
    const unseen = unseenPreviewSlugsRef.current;
    if (unseen.size === 0) return;
    const now = Date.now();
    for (const element of elements) {
      const landedAt = unseen.get(element.slug);
      if (landedAt === undefined) continue;
      unseen.delete(element.slug);
      if (now - landedAt <= UNSEEN_PREVIEW_WINDOW_MS) feedPatchQueueRef.current?.note([element.id], "preview");
    }
  }, [elements]);

  // Bump the feed cache-buster for a slug that is currently in the loaded feed.
  // Slugs outside the feed are ignored — their element is not mounted, so there is
  // nothing to refetch. This re-renders only the affected element (Grid keys the
  // version per GridItem), not the whole feed.
  const bumpFeedThumbVersion = useCallback((slug: string) => {
    if (!elementsRef.current.some((element) => element.slug === slug)) return;
    setFeedThumbVersions((prev) => {
      const next = new Map(prev);
      next.set(slug, (prev.get(slug) ?? 0) + 1);
      return next;
    });
  }, []);

  // The collection this tab is moving to because another tab renamed it.
  const followedCollectionRef = useRef<string | null>(null);
  // Redirect if navigated to a collection that doesn't exist: one without a
  // page in `channels`, whatever elements link its name (a collection exists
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

  const activeElements = elements;
  const gridRouteSnapshotReady =
    gridSnapshotIdentity?.routeKey === routeKeyFor(currentLocation);
  const renderedDetailElement = selectedElement ?? closingDetailElement;
  const renderedLinkedElementSlug = selectedElement?.slug
    ?? (detailChromeClosing ? closingDetailElement?.slug ?? null : null);
  const renderedLinkedTags = selectedElement
    ? selectedElementTags
    : (detailChromeClosing ? closingDetailTags : []);
  const topChromeSurfaceToken: NativeWindowChromeSurfaceToken = "--chrome";
  // The search overlay is modal: while it is open the feed answers no key,
  // ⌘K included (SPEC_SEARCH_OVERLAY.md; SPEC_AUDIT_FIXES.md, Г4.2).
  const gridKeyboardNavigationDisabled = Boolean(renderedDetailElement)
    || renamingElement !== null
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
    if (!renderedDetailElement || detailChromeClosing) {
      setDetailChromeEntered(false);
      return;
    }
    setDetailChromeEntered(false);
    const frame = window.requestAnimationFrame(() => {
      setDetailChromeEntered(true);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [detailChromeClosing, renderedDetailElement]);

  useEffect(() => {
    setImagePreview(null);
  }, [selectedElement?.slug]);

  const handleColumnCountChange = useCallback((n: number) => {
    gridColumnCountRef.current = n;
  }, []);

  // A route change made to follow a renamed collection keeps the open element
  // (SPEC_TABS.md, В18).
  const keepDetailOnRouteChangeRef = useRef(false);
  // The place the element's window stood over: the first run of the route's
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
    // In another place the element's window lands nowhere: it fades down over
    // the new feed, which stands under it by now (SPEC_ELEMENT_PEEK.md, О5, О11;
    // user's decision of 05.11.2026). A window already closing goes the same
    // way from where it stands.
    if (placeChanged) setPeekExit("switch");
    setSelectedElement(null);
    setSelectedElementAnchor(null);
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
  // `Rename…` of an element's menu (SPEC_FRONTEND.md, «RenameElementDialog»; user's
  // decision of 05.11.2026): the open element's name takes it, in the header that
  // holds it, the top row or the element's window. The dialog serves where that
  // field is not there or cannot take the focus: everything under the sidebar
  // over the feed is inert. Stable, so an element opening re-renders no feed element.
  const topRowNameFieldRef = useRef<ChromeNameFieldHandle>(null);
  const peekNameFieldRef = useRef<ChromeNameFieldHandle>(null);
  const handleRequestRename = useCallback((element: LightElement | IndexedElement) => {
    const nameField = () => {
      if (selectedElementRef.current?.slug !== element.slug || sidebarOverlayOpenRef.current) return null;
      return (detailViewRef.current === "peek" ? peekNameFieldRef : topRowNameFieldRef).current;
    };
    if (nameField()) afterMenuCloses(() => nameField()?.startEditing());
    else setRenamingElement(element);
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
  // user's decision of 11.11.2026). Full page, an open element's name takes the
  // place's room wherever the sidebar stands, through the name's exit
  // (SPEC_NARROW_WINDOW.md, У15). The element's window leaves its name out of
  // the row (SPEC_ELEMENT_PEEK.md, О5), and the place's name with it while the
  // sidebar is hidden: gone as the window opens, back as it begins to close.
  // By the view the element is seen in, read by the row itself.
  const topRowState = (seenElementView: ElementView) => {
    const detailElement = topRowElement(renderedDetailElement, seenElementView);
    const element: TopRowElementView = detailElement !== null
      ? "full"
      : selectedElement !== null && seenElementView === "peek" ? "window" : "none";
    const placeReplaced = !topRowShowsPlace({
      sidebar: !sidebarNarrow && !sidebarCollapsed ? "beside" : "hidden",
      element,
    });
    return { detailElement, placeReplaced };
  };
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
      renderedDetailElement !== null,
      sidebarSearchHasValue,
      isSyncing,
      elements.some((item) => item.content_in_cloud),
    ].join("|"),
  );



  // ── dnd-kit sensors ────────────────────────────────────────────────────
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
  );
  useEffect(() => followDragPointer(), []);

  // ── Channel preview elements (sidebar thumbnails) ─────────────────────────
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
  const [selectionElementError, setSelectionElementError] = useState<string | null>(null);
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
    // Everything and every author's feed hold these elements too.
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
    // The route's list is read again from its first element: a page retry for
    // the list on screen has nothing left to continue.
    cancelPageRetry();
    if (!retry) gridRetryAttemptsRef.current = 0;
    paginationRequestRef.current = null;
    setLoadingMoreElements(false);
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
    // The refresh path always targets the current route, so the loaded element
    // count is that route's loaded range. Round up to a whole number of pages
    // (minimum one) so the backend returns the full contiguous span.
    const loadedCount = preserveLoadedRange ? elementsRef.current.length : 0;
    const pageLimit = refreshPageLimit(loadedCount, GRID_PAGE_SIZE);
    // This read holds every element named until now; the elements named while it
    // is out are read after it (SPEC_FRONTEND.md, «Обновление ленты»).
    feedPatchQueueRef.current?.fullReadStarted();
    try {
      const grid = await fetchGridElements(placeAtStart, null, pageLimit, orderAtStart, retry ? "retry" : reason);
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
        elements: grid.elements.length,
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
      setTotalElements(snapshot.total_elements);
      // Kept outside React state: hovering elements and rows reads it on every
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

  // A new order re-reads the feed from its first element. The load bumps the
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
    if (!selectedElement) {
      setSelectedElementTags([]);
      return;
    }

    if ("tags" in selectedElement) {
      setSelectedElementTags(selectedElement.tags);
      return;
    }

    let cancelled = false;
    setSelectedElementTags([]);
    void getElement(selectedElement.slug)
      .then((full) => {
        if (!cancelled && full) {
          setSelectedElementTags(full.tags);
        }
      })
      .catch((error) => {
        console.error("Failed to load element tags:", error);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedElement]);

  // The delete window opens once its plan is here (user's decision of
  // 11.10.2026): the plan comes from the index at once, and the window shows
  // at its final width instead of widening when the media arrive. A closed
  // window keeps its plan, so it leaves at the width it had.
  useEffect(() => {
    if (!deleteTargetSlug) return;

    let cancelled = false;
    prepareDeleteElement(deleteTargetSlug)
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
    // The elements named while hidden waited on a timer too.
    feedPatchQueueRef.current?.flush();
  }, [flushRefreshQueue]);

  const handleElementMenuOpenChange = useCallback((slug: string, open: boolean) => {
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
    // The menu is gone, so the feed can finally close over the element. Its row
    // is read rather than filtered locally: the index is the only thing that
    // knows whether the element still belongs here. One element, not the feed:
    // until 15.11.2026 every closed element menu read the whole loaded feed
    // again (SPEC_FRONTEND.md, «Обновление ленты»).
    const released = elementsRef.current.find((element) => element.slug === slug);
    if (released) feedPatchQueueRef.current?.note([released.id], "element_menu");
  }, []);

  /// The feed after this page's own commands: the elements they named are read
  /// alone. Read in full when no command answered since the last refresh
  /// (the refresh has another cause), or when a command could not name its
  /// elements or failed (SPEC_FRONTEND.md, «Обновление ленты»).
  const readFeedAfterOwnChange = useCallback(async () => {
    const own = takeOwnFeedChanges();
    if (own === null || own.unknown) {
      await loadGridSnapshot({ invalidateCachedRoutes: true, preserveLoadedRange: true, reason: "own_command" });
      return;
    }
    if (own.elements.length === 0) {
      // The command changed no element's row (a media file no element shows), but
      // it changed the space: what reads the space reads it again.
      window.dispatchEvent(new Event("vault-refreshed"));
      return;
    }
    const queue = feedPatchQueueRef.current;
    if (!queue) return;
    queue.note(own.elements, "own_command");
    await queue.settled();
  }, [loadGridSnapshot]);
  /// The feed in full, whatever this page's commands named: for a change
  /// that names no elements.
  const readFeedInFull = useCallback(async (reason: FeedReadReason) => {
    takeOwnFeedChanges();
    await loadGridSnapshot({ invalidateCachedRoutes: true, preserveLoadedRange: true, reason });
  }, [loadGridSnapshot]);
  readFeedInFullRef.current = (reason) => (
    loadGridSnapshot({ invalidateCachedRoutes: true, preserveLoadedRange: true, reason })
  );

  /// The page after its own command: the feed by the elements the command named,
  /// the collections and the sidebar previews in full. `feedInFull`: the
  /// change names no elements (the first index of a space), and the feed is
  /// read in full for `feedInFull`.
  const reloadAllSnapshots = useCallback(async (feedInFull?: FeedReadReason) => {
    // A full read of the feed drops everything kept for the routes itself.
    dropCachedRoutes();
    await Promise.all([
      // The list keeps whatever the user had scrolled through: the named
      // elements change in place, and a full read reads the whole loaded range.
      // A read of the first page alone would unmount every element past it:
      // video restarts, posters refetch, and the feed visibly rebuilds around
      // an edit that touched one element.
      feedInFull === undefined ? readFeedAfterOwnChange() : readFeedInFull(feedInFull),
      loadTaxonomySnapshotState(),
      loadPreviews(),
    ]);
  }, [dropCachedRoutes, loadPreviews, loadTaxonomySnapshotState, readFeedAfterOwnChange, readFeedInFull]);

  // A failed next page is asked again on its own, a bounded number of times,
  // while the route load it continues is still the one on screen. Any route
  // read cancels it: that read brings the list again from its first element.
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

  const loadNextPage = useCallback(async ({ retry, rest = false }: { retry: boolean; rest?: boolean }) => {
    if (paginationRequestRef.current || !hasMoreElements) return;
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
    // The page comes after the last element of the list, by that element's place
    // in the feed's order and not by its number: elements added or removed
    // before it do not shift the page (SPEC_STORAGE.md, «Страница ленты по
    // ключу»).
    const lastAtStart = elementsRef.current[elementsRef.current.length - 1] ?? null;
    const routeLoadRequestIdAtStart = loadRequestIdRef.current;
    // The next page continues the list on screen, in that list's order.
    const orderAtStart = shownListRef.current?.order ?? getFeedDisplay().sort;
    // The page was read before a change the list already shows: asked again.
    let olderThanList = false;
    setLoadingMoreElements(true);
    try {
      const grid = await fetchGridElements(placeAtStart, lastAtStart, rest ? REST_OF_FEED : GRID_PAGE_SIZE, orderAtStart, "page");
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
      // hold elements as they were before a change the list already shows.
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
      setElements((prev) => {
        const seen = feedElementIds(prev);
        const appended = grid.elements.filter((element) => !seen.has(element.id));
        const nextElements = appended.length > 0 ? [...prev, ...appended] : prev;
        routeSnapshotCacheRef.current.set(placeKeyAtStart, {
          generation: grid.generation,
          elements: nextElements,
          total_elements: grid.total_elements,
          has_more: grid.has_more,
        });
        return nextElements;
      });
      setTotalElements(grid.total_elements);
      setHasMoreElements(grid.has_more);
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
        setLoadingMoreElements(false);
      }
      // Read now, the page is not older than the list.
      if (olderThanList) void loadNextPageRef.current({ retry, rest });
    }
  }, [appliedRouteLoadId, gridLoadError, hasMoreElements, projectionRevisionOwner, schedulePageRetry]);
  const loadNextPageRef = useRef(loadNextPage);
  loadNextPageRef.current = loadNextPage;

  // The feed's own request for the next page, or for all that is left of it.
  const loadMoreElements = useCallback((part?: { rest: boolean }) => loadNextPage({ retry: false, rest: part?.rest }), [loadNextPage]);

  // Paint the first page immediately, then warm exactly one additional page
  // for the active route. Subsequent pages remain demand-driven by Grid's
  // adaptive runway, so startup stays fast without exposing page boundaries
  // during a native trackpad flick.
  useEffect(() => {
    if (
      !vaultReady
      || feedViewMode !== "grid"
      || !gridRouteSnapshotReady
      || elements.length === 0
      || !hasMoreElements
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
    void loadMoreElements();
  }, [
    appliedRouteLoadId,
    elements.length,
    currentPlaceKey,
    feedViewMode,
    gridLoadError,
    gridRouteSnapshotReady,
    hasMoreElements,
    loadMoreElements,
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
  // Elements appeared while the onboarding was owed: the space's index is asked
  // again and records its first element, after which deleting every element leaves
  // an empty feed, not the introduction (О15).
  useEffect(() => {
    if (spaceOnboardingOwed === true && totalElements > 0) checkSpaceOnboarding();
  }, [checkSpaceOnboarding, spaceOnboardingOwed, totalElements]);

  useEffect(() => {
    let cancelled = false;
    setVaultReady(false);
    setOpenError(null);
    setIndexingError(null);
    setGridLoadError(null);
    setTaxonomyLoadError(null);
    setSelectionElementError(null);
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
          // The space's own feed choices, before its first element is read
          // (SPEC_FEED_DISPLAY.md, Д18): that read takes its order, so the
          // change of order asks for no second one.
          showFeedDisplayOf(result.vault_id);
          appliedFeedSortRef.current = getFeedDisplay().sort;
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
    if (!vaultReady || !placeLanded) {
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
          // Recorded when the feed shows elements with their content, not when
          // the route commits under skeletons (SPEC_AUDIT_FIXES.md, А8.2).
          void whenElementsRendered()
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
  }, [placeLanded, routeKeyFor, vaultPath, vaultReady]);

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
  /// place follows a renamed collection, the open element a renamed element, and
  /// an open element that is gone closes. A collection that is gone sends the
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
        keepDetailOnRouteChangeRef.current = selectedElementRef.current !== null;
        followedCollectionRef.current = rename.to;
        navigateRef.current(tabLocationPath({ kind: "collection", tag: rename.to }), { replace: true });
      }
    }
    // The editor's sessions follow their renamed notes before the open element
    // does (SPEC_EDITING.md, Л4.8).
    for (const rename of renames) {
      if (rename.kind === "element") followNoteRename(rename.from, rename.to);
    }
    const open = selectedElementRef.current;
    if (!open) return;
    const elementRename = renames.find((rename) => rename.kind === "element" && rename.from === open.slug);
    const slug = elementRename?.to ?? open.slug;
    if (elementRename) {
      setSelectedElement((current) => (
        current && current.slug === elementRename.from ? { ...current, slug: elementRename.to } : current
      ));
    }
    void getElement(slug)
      .then((full) => {
        // A note the editor holds stays open when it is gone: its text stays
        // in the editor, which asks the file what became of it (Л4.9).
        const held = !full && isNoteHeldForEditing(slug);
        if (held) noteMissingFromIndex(slug);
        setSelectedElement((current) => {
          if (!current || current.slug !== slug) return current;
          // Gone: closed. Renamed: the fresh element under its new name. Still
          // there: the element on screen stays as it is.
          if (!full) return held ? current : null;
          return elementRename ? full : current;
        });
        if (!full && !held) setSelectedElementAnchor(null);
      })
      .catch((error: unknown) => {
        console.error("Could not re-read the open element:", error);
      });
  };
  const followSpaceChangeRef = useRef(followSpaceChange);
  followSpaceChangeRef.current = followSpaceChange;

  // The place, the mode and the filter came back as the first state; the
  // open element and the scroll follow once the space is read.
  const [viewRestored, setViewRestored] = useState(restoreView === null);
  useEffect(() => {
    if (viewRestored || !initialLoadsDone) return;
    let cancelled = false;
    const finish = () => {
      if (cancelled) return;
      setViewRestored(true);
      onRestoredRef.current?.();
    };
    const element = restoreView?.open_element ?? null;
    if (!element) {
      finish();
      return;
    }
    // With its module in, the element renders at once.
    void Promise.all([getElement(element.slug), loadDetail()])
      .then(([full]) => {
        if (cancelled || !full) return;
        // An element that is gone stays closed (В18). It stands at once, in its
        // window too (SPEC_ELEMENT_PEEK.md, О10).
        openDetailElement(full, null, true);
      })
      .catch((error: unknown) => console.error("Could not reopen the tab's element:", error))
      .finally(finish);
    return () => {
      cancelled = true;
    };
  }, [initialLoadsDone, openDetailElement, restoreView, viewRestored]);

  // The element the tab started with is on the page, its picture decoded or
  // out of time, or could not be read: a window the element grows into may be
  // seen (SPEC_DRAG_ACTIONS.md, ДП21). Once.
  const elementPaintedRef = useRef(false);
  useEffect(() => {
    if (!tabPage || !viewRestored || !restoreView?.open_element || elementPaintedRef.current) return;
    let here = true;
    let cancelReport = () => {};
    const picture = document.querySelector<HTMLImageElement>("[data-detail-layout-mode] img");
    void Promise.race([
      picture?.decode?.().catch(() => {}),
      new Promise((resolve) => window.setTimeout(resolve, ELEMENT_PEEK_PREPARE_MAX_MS)),
    ]).then(() => {
      if (!here) return;
      cancelReport = afterTwoFrames(() => {
        elementPaintedRef.current = true;
        void tabElementPainted().catch((error: unknown) => console.error("Could not report the tab's element:", error));
      });
    });
    return () => {
      here = false;
      cancelReport();
    };
  }, [restoreView, tabPage, viewRestored]);

  // ── Back and forward through the tab's places (SPEC_TABS.md, В81) ───────
  // Every place the tab comes to by itself is recorded. A step asked by the
  // tab bar goes to its place and records nothing on the way; a place that
  // is gone (an element deleted, a collection renamed) settles the step where it
  // landed.
  const placeHistoryRef = useRef<PlaceHistory>(EMPTY_PLACE_HISTORY);
  const stepTargetRef = useRef<Place | null>(null);
  const reportedHistoryRef = useRef<{ back: boolean; forward: boolean } | null>(null);
  const handleDetailCloseRef = useRef<() => void>(() => {});
  const selectedSlug = selectedElement?.slug ?? null;
  const placeRef = useRef<Place>({ location: { kind: "everything" }, element: null });
  placeRef.current = { location: currentLocation, element: selectedSlug };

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
  // element a render later, and the new route with the old element is no place.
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
  // startTransition) and can land well after the element the step opens, which
  // commits at once. The step settles once the route it asked for is on
  // screen: settling earlier wrote the old route with the new element into the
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

  /// Go to `target`, unless a later step took over while its element was read.
  const goToPlace = useCallback(async (target: Place, latest: () => boolean) => {
    const element = target.element === null
      ? null
      : await getElement(target.element).catch((error: unknown) => {
        console.error("Could not read the element of a place:", error);
        return null;
      });
    if (!latest()) return;
    const current = placeRef.current;
    const routeChanges = placeKey(target.location) !== placeKey(current.location);
    if (routeChanges) {
      // The place's element opens over its route instead of being closed by it.
      if (element) keepDetailOnRouteChangeRef.current = true;
      stepRouteRef.current = { from: locationKeyRef.current, landed: null };
      navigate(tabLocationPath(target.location));
    }
    if (element) openDetailElement(element);
    else if (!routeChanges && current.element !== null) handleDetailCloseRef.current();
  }, [navigate, openDetailElement]);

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

  // The scroll comes back once its element is in the feed: pages are read on
  // until it is, and an element that is gone leaves the feed at its top (В18).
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
  // A scroll kept before the folder of elements moved finds its element in
  // the new place, the way the open element does: the backend answers its
  // old slug with the element (SPEC_ELEMENT_NAMING.md, ЭН5.4). Only a slug
  // in the old folder asks.
  useEffect(() => {
    const anchor = restoreView?.scroll_anchor;
    if (!anchor?.slug.startsWith(`${LEGACY_ELEMENTS_DIR}/`)) return;
    let cancelled = false;
    void getElement(anchor.slug)
      .then((full) => {
        if (cancelled || !full || full.slug === anchor.slug) return;
        setPendingScroll((current) => (
          current?.anchor.slug === anchor.slug ? { ...current, anchor: { ...current.anchor, slug: full.slug } } : current
        ));
      })
      .catch((error: unknown) => console.error("Could not find the tab's scroll element:", error));
    return () => {
      cancelled = true;
    };
  }, [restoreView]);
  // Pages asked for on the scroll's behalf: bounded, so a feed that never
  // brings the element back cannot be read forever.
  const scrollRestorePagesRef = useRef(0);
  const scrollRestoreAnchor = useMemo(() => (
    pendingScroll && elements.some((item) => item.slug === pendingScroll.anchor.slug)
      ? pendingScroll.anchor
      : null
  ), [elements, pendingScroll]);
  useEffect(() => {
    if (!pendingScroll || !initialLoadsDone) return;
    if (currentPlaceKey !== pendingScroll.routeKey || gridLoadError !== null) {
      setPendingScroll(null);
      return;
    }
    // Graph shows the place without its feed: no page is read for a scroll
    // until the feed is back.
    if (feedViewMode !== "grid") return;
    if (!gridRouteSnapshotReady || scrollRestoreAnchor || loadingMoreElements) return;
    if (hasMoreElements && scrollRestorePagesRef.current < SCROLL_RESTORE_PAGE_LIMIT) {
      scrollRestorePagesRef.current += 1;
      void loadMoreElements();
      return;
    }
    setPendingScroll(null);
  }, [
    appliedRouteLoadId,
    currentPlaceKey,
    feedViewMode,
    gridLoadError,
    gridRouteSnapshotReady,
    hasMoreElements,
    initialLoadsDone,
    loadMoreElements,
    loadingMoreElements,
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
  const tabViewInputRef = useRef({ currentLocation, feedViewMode, mainViewMode, selectedElement, sidebarSearchQuery });
  tabViewInputRef.current = { currentLocation, feedViewMode, mainViewMode, selectedElement, sidebarSearchQuery };
  const readTabView = useCallback((): TabView => {
    const input = tabViewInputRef.current;
    return {
      location: input.currentLocation,
      mode: input.mainViewMode,
      open_element: input.selectedElement
        ? {
          slug: input.selectedElement.slug,
          // The element's visible title, else its label without folder or
          // extension (SPEC_DISPLAY_TITLE.md; SPEC_TABS.md, В47).
          title: getNavigationLabel(input.selectedElement),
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
  }, [currentPlaceKey, mainViewMode, pendingScroll, selectedElement?.slug, sidebarSearchQuery]);
  // What the tab says, its place or its open element (В47), goes out at once:
  // the tab's label changes with the top row's path, not up to a report's
  // interval later (user's remark of 23.10.2026).
  const selectedElementLabel = selectedElement ? getNavigationLabel(selectedElement) : null;
  useEffect(() => {
    reporterRef.current?.flush();
  }, [currentPlaceKey, selectedElement?.slug, selectedElementLabel]);

  // The space was opened from outside and this tab shows it (В72).
  useEffect(() => {
    if (!tabPage) return;
    const subscription = listenPage(TAB_GO_EVERYTHING_EVENT, () => {
      setPendingScroll(null);
      setSelectedElement(null);
      setSelectedElementAnchor(null);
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

    unlistenFns.push(listenPage<ElementAddedEvent>("element:added", (event) => {
      // The very first element this space ever saved gets its one sentence about
      // being a file (О19): the feed was empty, the marker was never shown.
      // The lead tab alone marks it (SPEC_TABS.md, В19).
      if (leadRef.current && firstElementPendingRef.current && elementsRef.current.length === 0) {
        firstElementPendingRef.current = false;
        setFirstElementSlug(event.payload.slug);
        void completeFirstElementMarker().catch(() => {});
      }
      invalidateRoutesForTags(event.payload.tags);
      scheduleRefresh({
        grid: currentTagRef.current === undefined || event.payload.tags.includes(currentTagRef.current),
        taxonomy: true,
        previews: true,
      });
    }));

    unlistenFns.push(listenPage<ElementRemovedEvent>("element:removed", (event) => {
      invalidateRoutesForTags(event.payload.tags);
      scheduleRefresh({
        grid: currentTagRef.current === undefined || event.payload.tags.includes(currentTagRef.current),
        taxonomy: true,
        previews: true,
      });
    }));

    // The folder of elements moved (SPEC_ELEMENT_NAMING.md, ЭН7.4, step 6):
    // the open element, its editor's session and the scroll anchor follow;
    // the feed reads again with the same ids, so no tile is drawn again.
    unlistenFns.push(listenPage<ElementFolderMovedPayload>(ELEMENT_FOLDER_MOVED_EVENT, (event) => {
      const move = event.payload;
      const open = selectedElementRef.current;
      if (open) {
        const to = followElementFolder(open.slug, move);
        if (to !== open.slug) {
          followNoteRename(open.slug, to);
          setSelectedElement((current) => (
            current && current.slug === open.slug ? { ...current, slug: to } : current
          ));
        }
      }
      setPendingScroll((current) => (
        current && followElementFolder(current.anchor.slug, move) !== current.anchor.slug
          ? { ...current, anchor: { ...current.anchor, slug: followElementFolder(current.anchor.slug, move) } }
          : current
      ));
      invalidateRouteSnapshots();
      scheduleRefresh({ grid: true, taxonomy: true, previews: true }, 0);
    }));

    unlistenFns.push(listenPage<ElementRenamedEvent>("element:renamed", (event) => {
      // The editor's session of the note follows it first (SPEC_EDITING.md,
      // Л4.8).
      followNoteRename(event.payload.old_slug, event.payload.new_slug);
      invalidateRouteSnapshots();
      setSelectedElement((current) => {
        if (!current || current.slug !== event.payload.old_slug) {
          return current;
        }
        return {
          ...current,
          slug: event.payload.new_slug,
        };
      });
      void getElement(event.payload.new_slug)
        .then((full) => {
          if (!full) {
            return;
          }
          setSelectedElement((current) => {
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
          console.error("Failed to refresh renamed element:", error);
        });
      scheduleRefresh({
        grid: true,
        previews: true,
      }, 0);
    }));

    unlistenFns.push(listenPage<ThumbUpdatedEvent>("thumb:updated", (event) => {
      if (event.payload.path && event.payload.path !== vaultPathRef.current) return;
      invalidateRouteSnapshots();
      const shown = elementsRef.current.find((element) => element.slug === event.payload.slug);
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
      // tab's place and open element follow renames and leave what is gone
      // (SPEC_TABS.md, В15, В18).
      followSpaceChangeRef.current(event.payload.renames ?? []);
      // A command of another tab names the elements it changed: this tab reads
      // those rows. News without the names is read in full (SPEC_FRONTEND.md,
      // «Обновление ленты»).
      const elements = event.payload.elements ?? null;
      if (elements === null) {
        invalidateRouteSnapshots();
      } else {
        dropCachedRoutes();
        feedPatchQueueRef.current?.note(elements, "news");
      }
      followSpaceNews(elements === null);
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
    // Cmd+F closes the overlay (SPEC_SEARCH_OVERLAY.md). An open element is a
    // surface the overlay opens over, not an overlay of its own (user's report
    // of 07.10.2026: Cmd+F did nothing over an open element); a dialog, menu or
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
    element: LightElement | IndexedElement | null,
    newWindow: boolean,
  ) => {
    const view: TabView = {
      location: place,
      mode: mainViewMode,
      open_element: element ? { slug: element.slug, title: getNavigationLabel(element) } : null,
      scroll_anchor: null,
      collection_filter: "",
    };
    void openPlace(view, newWindow).catch((error: unknown) => {
      logTabBarFailure(newWindow ? "open a new window" : "open a new tab", error);
    });
  }, [mainViewMode]);
  const handleOpenElementElsewhere = useCallback(
    (element: LightElement | IndexedElement, newWindow: boolean) => openPlaceElsewhere(currentLocation, element, newWindow),
    [currentLocation, openPlaceElsewhere],
  );
  const handleOpenRouteElsewhere = useCallback((to: string, newWindow: boolean) => {
    openPlaceElsewhere(tabLocationFromPath(to), null, newWindow);
  }, [openPlaceElsewhere]);
  /// A row of Find: the window closes as at any choice, and the element opens
  /// here, or with ⌘ in a new tab and with ⇧⌘ in a new window (В82, user's
  /// decision of 02.12.2026).
  const handleSearchOverlayOpenElement = useCallback((element: LightElement, place: OpenPlace = "here") => {
    setSearchOverlayOpen(false);
    if (place !== "here" && tabPage) {
      openPlaceElsewhere(currentLocation, element, place === "window");
      return;
    }
    openDetailElement(element);
  }, [currentLocation, openDetailElement, openPlaceElsewhere, tabPage]);

  // ── Elements dragged onto the tab bar (SPEC_TABS.md, В86) ─────────────────
  // A tab each, as `openPlaceElsewhere` makes one: this space, the element open
  // over this tab's place, in this tab's mode.
  const elementTitleOf = useCallback((slug: string) => {
    const element = elements.find((candidate) => candidate.slug === slug)
      ?? renderedDragElements.find((candidate) => candidate.slug === slug);
    return element ? getNavigationLabel(element) : getFileName({ slug });
  }, [elements, renderedDragElements]);
  /// A tab each for dragged elements (В86, п. 5): the grabbed element's first, the
  /// rest in the feed's order.
  const elementTabViews = useCallback((slugs: readonly string[], grabbed: string): TabView[] => (
    elementTabsOrder(slugs, elements.map((element) => element.slug), grabbed).map((slug) => ({
      location: currentLocation,
      mode: mainViewMode,
      open_element: { slug, title: elementTitleOf(slug) },
      scroll_anchor: null,
      collection_filter: "",
    }))
  ), [elements, elementTitleOf, currentLocation, mainViewMode]);
  // A selection's `Open in New Tab` and `Open in New Window`: a tab each in
  // the feed's order, in this window or in one new window; from 15 tabs the
  // tab asks first, as a drop on the bar does (SPEC_TABS.md, В86, п. 6).
  const [placesAsked, setPlacesAsked] = useState<{ views: TabView[]; newWindow: boolean } | null>(null);
  const openElementsElsewhere = useCallback((slugs: readonly string[], newWindow: boolean) => {
    const [first] = elementTabsOrder(slugs, elements.map((element) => element.slug), slugs[0] ?? "");
    if (first === undefined) return;
    const views = elementTabViews(slugs, first);
    if (asksBeforeOpening(views.length)) {
      setPlacesAsked({ views, newWindow });
      return;
    }
    void openPlaces(views, newWindow).catch((error: unknown) => {
      logTabBarFailure(newWindow ? "open a new window" : "open a new tab", error);
    });
  }, [elementTabViews, elements]);
  const answerPlacesAsked = useCallback((open: boolean) => {
    const asked = placesAsked;
    setPlacesAsked(null);
    if (!open || asked === null) return;
    void openPlaces(asked.views, asked.newWindow).catch((error: unknown) => {
      logTabBarFailure(asked.newWindow ? "open a new window" : "open a new tab", error);
    });
  }, [placesAsked]);
  /// The collections that hold every dragged element: a drop there changes
  /// nothing (SPEC_DRAG_ACTIONS.md, ДП3, `Connected`).
  const elementDragConnected = useMemo(
    () => collectionsOfAll(elementDragSlugs, renderedDragElements, elementDragSourceTag),
    [elementDragSlugs, elementDragSourceTag, renderedDragElements],
  );
  useEffect(() => {
    if (elementDragActive) pageDrag.carry({ kind: "elements", connected: elementDragConnected, copy: false });
  }, [elementDragActive, elementDragConnected, pageDrag]);
  const elementDragInput = useMemo((): ElementDragAcrossInput | null => {
    if (!elementDragActive || elementDragSlug === null) return null;
    const slugs = elementDragSlugs.length > 0 ? elementDragSlugs : [elementDragSlug];
    const views = elementTabViews(slugs, elementDragSlug);
    const stacked = renderedDragElements.slice(0, DRAG_STACK_DEPTH);
    return {
      drag: elementDragNumber,
      title: elementTitleOf(elementDragSlug),
      views,
      slugs,
      confirm: asksBeforeOpening(views.length),
      connected: elementDragConnected,
      press: elementDragPress,
      stack: vaultPath && stacked.length > 0
        ? {
            elements: stacked,
            ...dragLift,
            thumb_versions: stacked.map((element) => feedThumbVersions.get(element.slug) ?? null),
            look: outsideLook(vaultPath, thumbsRootPath),
          }
        : null,
    };
  }, [
    dragLift,
    elementDragActive,
    elementDragConnected,
    elementDragNumber,
    elementDragPress,
    elementDragSlug,
    elementDragSlugs,
    elementTabViews,
    elementTitleOf,
    feedThumbVersions,
    renderedDragElements,
    thumbsRootPath,
    vaultPath,
  ]);
  useEffect(() => () => {
    pageDrag.end();
  }, [pageDrag]);
  const { letGo: letElementsGo, drawer: elementsDrawer } = useElementDragAcrossWindows({
    enabled: tabPage,
    drag: elementDragInput,
    pageDrag,
    onLost: cancelLibraryDrag,
  });
  /// `Open N tabs?` for elements let go over this window's bar, from this window
  /// or another (В86, п. 6): the backend asks the window the tabs come in.
  const [elementTabsAsked, setElementTabsAsked] = useState<number | null>(null);
  /// What of this page is under elements dragged in another window (ПК4): a
  /// collection's row, the open collection's feed, or the sidebar's filter,
  /// where they found an untitled collection (decision of 16.11.2026).
  const [remoteTarget, setRemoteTarget] = useState<DragTarget>(NO_DRAG_TARGET);
  /// The same, kept bright under what was just let go on it, from any window.
  const { target: landingTarget, hold: holdLandingTarget, release: releaseLandingTarget } = useLandingTarget();
  const litTarget = remoteTarget.kind === "nowhere" ? landingTarget : remoteTarget;
  const remoteDropRowKey = litTarget.kind === "collection" && litTarget.at === "row" ? `tag:${litTarget.tag}` : null;
  const remoteFeedOver = litTarget.kind === "collection" && litTarget.at === "feed";
  const remoteSearchOver = litTarget.kind === "new_collection";
  // The other spaces `Copy to Space` offers: read for this space, and again
  // as the window comes forward, after a space was added or removed.
  useEffect(() => {
    if (!tabPage) return;
    refreshOtherSpaces(vaultPath);
    const refresh = () => refreshOtherSpaces(vaultPath);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [tabPage, vaultPath]);
  const performElementDropRef = useRef<(drop: PageDrop, slugs: string[], fromVault: string | null) => void>(() => undefined);
  useEffect(() => {
    if (!tabPage) return;
    // The rows answer first, as under this page's own drag; the feed of the
    // open collection takes any element dragged from another window of the
    // space (SPEC_OUTSIDE_WINDOW.md, ПК4, decision of 02.12.2026).
    const dropAt = (point: ScreenPoint, copy: boolean, connected: string[]): PageDrop => {
      const target = dropTargetAt(point.x, point.y, { feed: true });
      return { target, action: dragActionAt(target, { kind: "elements", connected, copy }) };
    };
    // What this page said last of the elements over it; nothing once they left.
    let said: DropWord | null = null;
    let over: { point: ScreenPoint; copy: boolean; connected: string[] } | null = null;
    const answer = () => {
      if (over === null) return;
      const { target, action } = dropAt(over.point, over.copy, over.connected);
      // Elements of another space are copied, not found a collection of.
      const answering = over.copy && target.kind === "new_collection" ? NO_DRAG_TARGET : target;
      setRemoteTarget((shown) => (sameDragTarget(shown, answering) ? shown : answering));
      const word: DropWord = { action, into: dropPlaceAt(over.point, action) };
      if (said !== null && sameDropWord(word, said)) return;
      said = word;
      reportElements((seq) => reportElementAction(seq, word.action, word.into)).catch((error: unknown) => {
        logTabBarFailure("name what a drop here would do", error);
      });
    };
    const gone = () => {
      over = null;
      said = null;
      setRemoteTarget(NO_DRAG_TARGET);
      window.removeEventListener("scroll", answer, true);
    };
    const subscriptions = [
      listenPage<ElementDragOver>(ELEMENT_DRAG_OVER_EVENT, (event) => {
        const { point, copy, connected } = event.payload;
        if (point === null) {
          gone();
          return;
        }
        over = { point, copy, connected };
        // The page may scroll under a pointer at rest.
        window.addEventListener("scroll", answer, true);
        answer();
      }),
      listenPage<ElementDragDrop>(ELEMENT_DRAG_DROP_EVENT, (event) => {
        gone();
        const { point, slugs, from_vault: fromVault, connected } = event.payload;
        const drop = dropAt(point, fromVault !== null, connected);
        if (drop.action !== "open_in_new_window") {
          const into = dropPlaceAt(point, drop.action);
          landElements(into);
          holdLandingTarget(drop);
          releaseLandingTarget(dragLandingMs(into));
        }
        performElementDropRef.current(drop, slugs, fromVault);
      }),
      listenPage<ElementTabsConfirm>(ELEMENT_TABS_CONFIRM_EVENT, (event) => setElementTabsAsked(event.payload.count)),
      listenPage<null>(MEDIA_FILE_DRAG_OUT_EVENT, () => {
        mediaFileOutRef.current = true;
        setMediaFileOut(true);
      }),
    ];
    return () => {
      window.removeEventListener("scroll", answer, true);
      for (const subscription of subscriptions) void subscription.then((unlisten) => unlisten(), () => undefined);
    };
  }, [holdLandingTarget, releaseLandingTarget, tabPage]);
  // ⌘A of the feed and of the page's fields (SPEC_EDITING.md, Л12).
  useEffect(() => (tabPage ? hearEditMenu() : undefined), [tabPage]);
  const answerElementTabsAsked = useCallback((open: boolean) => {
    setElementTabsAsked(null);
    answerElementTabs(open).catch((error: unknown) => logTabBarFailure("open the elements in new tabs", error));
  }, []);

  const handleOpenSettings = useCallback(() => {
    void openSettingsWindow().catch((error: unknown) => {
      logTabBarFailure("open Settings", error);
    });
  }, []);

  // Graph takes the feed off the page; the feed's element at its top waits as
  // the scroll to come back to, the same anchor a restored tab returns to
  // (SPEC_GRAPH_VIEW.md, «Возврат из графа»). An author's feed has no graph
  // and stays on the page.
  const feedViewModeRef = useRef(feedViewMode);
  feedViewModeRef.current = feedViewMode;
  const handleMainViewModeChange = useCallback((next: MainViewMode) => {
    // The other view takes the place of the feed under the element's window: it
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
        // Each return gets its own bound of pages to find the element in.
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
      } else if (key === ELEMENT_RADIUS_STORAGE_KEY) {
        applyElementRadius(getStoredElementRadius());
      } else if (key === DENSITY_STORAGE_KEY) {
        applyDensity(getStoredDensity());
      } else if (isFeedDisplayKey(key)) {
        // The feed's choices of a space, chosen in another tab: this page
        // re-reads its own space's (SPEC_FEED_DISPLAY.md, Д18).
        reloadFeedDisplay();
      } else if (key === TOOLBAR_BUTTONS_STORAGE_KEY) {
        reloadToolbarButtons();
      } else if (key === ELEMENT_VIEW_STORAGE_KEY) {
        // SPEC_ELEMENT_PEEK.md, О1: the open element's view chosen in another tab.
        reloadElementView();
      } else if (key === PEEK_WIDTH_STORAGE_KEY) {
        // SPEC_ELEMENT_PEEK.md, О3: the Peek window's width chosen in another tab.
        reloadPeekWidth();
      } else if (key === CONTENT_FONT_STORAGE_KEY) {
        applyContentFont(getStoredContentFont());
      } else if (key === INTERFACE_FONT_STORAGE_KEY) {
        // Element metrics are measured with the interface font and resolved at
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

  // The page's own commands, one availability function each (src/lib/barCommands.ts):
  // the keydown handler below and the bottom bar read the same functions. They
  // close over state declared further down, so the handler reads the latest
  // through this ref.
  const pageCommandsRef = useRef<PageCommands>({
    newCollectionAction: () => null,
    switchSpaceAction: () => null,
    elementMenuAction: () => null,
  });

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
        // Opens over an open element too; only a layer above the element holds it.
        // The image preview lets it through and goes first (15.11.2026).
        if (!isImagePreviewTarget(e.target) && isDetailShortcutBlockedTarget(e.target)) return;
        e.preventDefault();
        handleSurfaceSearchShortcut(searchSurface);
        return;
      }
      // Over the image preview ⇧⌘N takes the picture away and runs, ⇧⌘O asks
      // for a folder over it (user's decision of 15.11.2026). The preview's other
      // keys do not pass.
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
      const spaceCommand = commandPressed("switch-space", e)
        ? "switch-space"
        : commandPressed("new-collection", e) ? "new-collection" : null;
      if (spaceCommand !== null) {
        // ⇧⌘N and ⇧⌘O type nothing and the editor leaves them (SPEC_EDITING.md,
        // Л12): they act from a field, from the text and over an open element
        // as ⌘F does; only a layer above the page keeps them (SPEC_KEYBOARD.md,
        // «Global»; AUDIT_KEYBOARD.md, 4.4).
        const commands = pageCommandsRef.current;
        const act = spaceCommand === "switch-space"
          ? commands.switchSpaceAction(keyPlace(e))
          : commands.newCollectionAction(keyPlace(e));
        if (act === null) return;
        e.preventDefault();
        act("key");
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
      if (commandPressed("open-menu", e)) {
        const act = pageCommandsRef.current.elementMenuAction(keyPlace(e));
        if (act === null) return;
        e.preventDefault();
        act("key");
        return;
      }
      if (commandPressed("copy-path", e) && selectedElement) {
        if (isDetailShortcutBlockedTarget(e.target)) return;
        e.preventDefault();
        copyTextToClipboard(elementMarkdownPath(vaultPath, selectedElement.slug), COPY_PATH_FAILED_TITLE);
        return;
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
    runPastImagePreview,
    selectedElement,
    toggleSidebar,
    vaultPath,
  ]);

  // ── Element navigation ──────────────────────────────────────────────────────

  const handleElementClick = useCallback((element: LightElement) => {
    openDetailElement(element);
  }, [openDetailElement]);

  const handleDetailClose = useCallback((options?: MotionOptions) => {
    if (!selectedElement || detailChromeClosing) return;
    // A handler may hand its event in: only an explicit `byKey` counts.
    const byKey = options?.byKey === true;
    // The closed full page stays drawn exactly as long as the top rows fade
    // out, Отклик's leaving; Off and a key hold it not at all (В1, Р3).
    const holdMs = roleMs("response", "exit", { byKey });
    requestGridFocusRestore(selectedElement.slug);
    setSelectedElementAnchor(null);
    setDetailChromeEntered(false);
    topRowsByKey.set(byKey);
    if (holdMs === 0) {
      // Nothing fades: the closed page is not held (В1).
      setSelectedElement(null);
      cancelPendingDetailClose();
      return;
    }
    setClosingDetailElement(selectedElement);
    setClosingDetailFullPage(seenElementViewOf(elementHandover.get(), detailViewRef.current) === "full");
    setClosingDetailTags(selectedElementTags);
    setDetailChromeClosing(true);
    setSelectedElement(null);
    if (detailCloseTimerRef.current !== null) {
      window.clearTimeout(detailCloseTimerRef.current);
    }
    detailCloseTimerRef.current = window.setTimeout(() => {
      detailCloseTimerRef.current = null;
      cancelPendingDetailClose();
    }, holdMs);
  }, [
    selectedElement,
    selectedElementTags,
    detailChromeClosing,
    cancelPendingDetailClose,
    requestGridFocusRestore,
    elementHandover,
    topRowsByKey,
  ]);
  handleDetailCloseRef.current = handleDetailClose;

  // SPEC_ELEMENT_PEEK.md, О5: over the element's window the top row's view
  // switch works as with no element open; the window closes with it and fades
  // down over the other view (О11).
  const handleTopRowViewModeChange = useCallback((next: MainViewMode) => {
    if (selectedElementRef.current && detailViewRef.current === "peek") {
      handleDetailClose();
    }
    handleMainViewModeChange(next);
  }, [handleDetailClose, handleMainViewModeChange]);

  // SPEC_ELEMENT_PEEK.md, О9, О16, О17: the open element goes back to its
  // window; a way to the full page not yet ended turns round in its window.
  const givePeekBack = useCallback(() => {
    elementHandover.set((handover) => (handover === "toFull" ? null : "toWindow"));
  }, [elementHandover]);

  // SPEC_ELEMENT_PEEK.md, О17: the window's way to the full page, by
  // its button or the right part's width.
  const sendPeekToFull = useCallback(() => {
    elementHandover.set("toFull");
  }, [elementHandover]);

  // The element changed frames: it stands as the full page, or in its window,
  // from this commit, and the top rows change with it at once (В1): the
  // commit renders them and the element's frame, not the page. The full
  // page takes the keyboard the window held: the window stood out of reach on
  // its way, so the focus fell to the page (М9).
  const handleElementHandOver = useCallback((to: "full" | "window") => {
    elementHandover.set(null);
    topRowsByKey.set(true);
    if (to !== "full") return;
    queueMicrotask(() => {
      const active = document.activeElement;
      if (active === null || active === document.body) focusOpenElementRoot();
    });
  }, [elementHandover, topRowsByKey]);

  // An element that closes or changes hands nothing over.
  useEffect(() => {
    if (!selectedElement) elementHandover.set(null);
  }, [elementHandover, selectedElement]);

  // SPEC_ELEMENT_PEEK.md, О1, О9 (user's decision of 30.10.2026): the
  // open element's buttons choose «Open elements in» as the settings window does, stored
  // and told to every tab and window, and this element follows it at once.
  const chooseOpenElementView = useCallback((next: ElementView) => {
    setElementView(next);
    broadcastSettingsChange(ELEMENT_VIEW_STORAGE_KEY);
    setDetailElementView(next);
  }, []);

  // SPEC_ELEMENT_PEEK.md, О9, О16, О17: Full page chosen; the window
  // goes to the full page, its edges to the right part's, and the same element
  // stands full page at any width of the right part.
  const handlePeekExpand = useCallback(() => {
    sendPeekToFull();
    chooseOpenElementView("full");
  }, [chooseOpenElementView, sendPeekToFull]);

  // SPEC_ELEMENT_PEEK.md, О9, О16: Peek chosen; the full page gives the
  // element to its window, and the right part's width decides from now on.
  const handlePeekCollapse = useCallback(() => {
    if (!selectedElementRef.current) return;
    givePeekBack();
    chooseOpenElementView("peek");
  }, [chooseOpenElementView, givePeekBack]);

  // SPEC_ELEMENT_PEEK.md, О16 (user's decision of 30.10.2026): the
  // right part's width alone decides whether an element standing by Peek is in
  // its window or full page, live, both ways. Heard as the right part places
  // itself, in the frame its width changes.
  const handlePeekAreaWidth = useCallback((width: number) => {
    const holds = peekAreaHoldsWindow(width);
    if (holds === peekAreaHoldsRef.current) return;
    const chosen = detailElementViewRef.current;
    const before = openElementView({ chosen, areaHolds: peekAreaHoldsRef.current });
    const after = openElementView({ chosen, areaHolds: holds });
    peekAreaHoldsRef.current = holds;
    if (!selectedElementRef.current) return;
    if (before !== after) {
      if (after === "peek") givePeekBack();
      else sendPeekToFull();
    }
    setDetailAreaHolds(holds);
  }, [givePeekBack, sendPeekToFull]);

  // SPEC_ELEMENT_PEEK.md, О10: the input that opened an element decides how
  // its window comes.
  useEffect(() => listenPeekInput(), []);

  const handleScrollToTop = useCallback(() => {
    if (selectedElement) {
      if (detailChromeClosing) return;
      const holdMs = roleMs("response", "exit");
      setSelectedElementAnchor(null);
      setDetailChromeEntered(false);
      topRowsByKey.set(false);
      if (holdMs === 0) {
        setSelectedElement(null);
        setScrollToTopSignal((n) => n + 1);
        cancelPendingDetailClose();
        return;
      }
      setClosingDetailElement(selectedElement);
      setClosingDetailFullPage(seenElementViewOf(elementHandover.get(), detailViewRef.current) === "full");
      setClosingDetailTags(selectedElementTags);
      setDetailChromeClosing(true);
      setSelectedElement(null);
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
    selectedElement,
    selectedElementTags,
    detailChromeClosing,
    cancelPendingDetailClose,
    elementHandover,
    topRowsByKey,
  ]);

  const handleDetailNavigate = useCallback(
    async (direction: "prev" | "next" | "up" | "down") => {
      if (!selectedElement) return;
      const idx = activeElements.findIndex((b) => b.id === selectedElement.id);
      if (idx === -1) return;
      const cols = gridColumnCountRef.current;
      let newIdx: number;
      switch (direction) {
        case "prev":  newIdx = idx - 1; break;
        case "next":  newIdx = idx + 1; break;
        case "up":    newIdx = idx - cols; break;
        case "down":  newIdx = idx + cols; break;
      }
      if (newIdx >= 0 && newIdx < activeElements.length) {
        const target = activeElements[newIdx]!;
        openDetailElement(target);
      }
    },
    [selectedElement, activeElements, openDetailElement],
  );

  /// A note of the open element: a row of its panel, a link or an embed of its
  /// text. ⌘ opens it in a new tab, ⇧⌘ in a new window (В82).
  const handleOpenRelatedNote = useCallback((slug: string, place: OpenPlace = "here") => {
    const anchor = relatedNoteSubpath(slug);
    void getElement(baseRelatedNoteSlug(slug))
      .then((element) => {
        if (!element) return;
        if (place !== "here" && tabPage) {
          openPlaceElsewhere(currentLocation, element, place === "window");
          return;
        }
        openDetailElement(element, anchor);
      })
      .catch((error) => {
        console.error("Failed to open related note:", error);
      });
  }, [currentLocation, openDetailElement, openPlaceElsewhere, tabPage]);

  // The open element's author heading: the feed of that author's elements. Opened
  // from that feed already, it only closes the element (SPEC_ELEMENT_ASSOCIATIONS.md).
  const handleOpenAuthorFeed = useCallback((author: string, place: OpenPlace = "here") => {
    const target: TabLocation = { kind: "author", author };
    // ⌘ opens the feed in a new tab, ⇧⌘ in a new window (В82).
    if (place !== "here" && tabPage) {
      openPlaceElsewhere(target, null, place === "window");
      return;
    }
    if (placeKey(target) === currentPlaceKeyRef.current) {
      handleDetailCloseRef.current();
      return;
    }
    navigate(tabLocationPath(target));
  }, [navigate, openPlaceElsewhere, tabPage]);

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
  // its page, so a name elements link without one is no row and in no count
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
            // the feed as well rebuilt hundreds of elements right after the drop.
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
  // «Sidebar»). It comes from the feed's left edge, from an open element with the
  // keyboard not in text (М9), and from the graph (М10).
  const sidebarKeyboardFocus = useSidebarKeyboardFocus({
    rows: sidebarSearchNavigationRows,
    currentRowKey: currentLocation.kind === "everything"
      ? SIDEBAR_ALL_ROW_KEY
      : currentLocation.kind === "collection" ? `tag:${currentLocation.tag}` : null,
    feedOnScreen: feedViewMode === "grid",
    elementOpen: selectedElement !== null,
    sidebarShown,
    openedForKeyboard: sidebarOpenedForKeyboard,
    overFeed: sidebarNarrow,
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
        || renderedDetailElement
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
  }, [handleMainViewModeChange, mainViewMode, onAuthorPlace, renderedDetailElement]);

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
        || renderedDetailElement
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
  }, [currentTag, reloadAllSnapshots, renderedDetailElement]);

  // ── ⌘/ — the full command table, in Settings ──────────────────────────
  //
  // The list lives in the Shortcuts section, where it can also be changed;
  // a second copy of it as an overlay would be one more place to keep true.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!commandPressed("commands-overlay", e)) return;
      // From a field and from the text too: ⌘/ types nothing and the editor
      // names it Mine's (SPEC_EDITING.md, Л12; AUDIT_KEYBOARD.md, 4.4).
      if (e.defaultPrevented) return;
      e.preventDefault();
      void openSettingsWindow("shortcuts");
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // ── Opt+Cmd+Up/Down — switch channels ─────────────────────────────────
  //
  // Works with an element open: the element belongs to the channel being left, so it
  // closes and the feed moves on. Detail is a full-screen viewer inside the same
  // route, not a modal that owns the keyboard — it does not even intercept the
  // arrows — so `isDetailShortcutBlockedTarget` lets it through while still
  // blocking menus, listboxes, the image preview and other dialogs.
  //
  // A collapsed sidebar takes the command away: stepping through a list nobody
  // can see moves the feed with no way to tell where it landed in the order.
  // A selection keeps the keyboard in the feed: the step would clear it with the
  // place (SPEC_GROUP_SELECTION.md), so ⌘⌥↑↓ does nothing then, as ArrowLeft in
  // the left column (AUDIT_KEYBOARD.md, 4.10). The chords match exactly, through
  // the registry. One function for the key and the bar's reference entry.
  const switchCollectionAvailable = useCallback((at: KeyboardPlace) => (
    sidebarShown
    && orderedTags.length > 0
    && !hasSelection
    && !isEditableKeyboardTarget(at.target)
    && !isDetailShortcutBlockedTarget(at.target)
  ), [hasSelection, orderedTags.length, sidebarShown]);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !commandPressed("switch-collection", e)) return;
      if (!switchCollectionAvailable(keyPlace(e))) return;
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
      // The element's window closes as the route lands, the new feed under it
      // (SPEC_ELEMENT_PEEK.md, О11).
      if (selectedElement && detailViewRef.current !== "peek") handleDetailClose({ byKey: true });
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
    selectedElement,
    switchCollectionAvailable,
    handleDetailClose,
  ]);


  // ── Channel management ─────────────────────────────────────────────────

  /// Connect elements to a collection or disconnect them: one element through its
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
          await setElementsMembership(uniqueSlugs, tag, connected);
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
      const openSlug = selectedElementRef.current?.slug;
      if (openSlug !== undefined && uniqueSlugs.includes(openSlug)) {
        const nextTags = (current: string[]) => (
          connected
            ? (current.includes(tag) ? current : [...current, tag])
            : current.filter((item) => item !== tag)
        );
        setSelectedElementTags(nextTags);
        setSelectedElement((current) => (
          current && uniqueSlugs.includes(current.slug) && "tags" in current
            ? { ...current, tags: nextTags(current.tags) }
            : current
        ));
      }
      return true;
    },
    [],
  );

  const attachElementsToTag = useCallback(
    (slugs: string[], tag: string) => applyMembership(slugs, tag, true),
    [applyMembership],
  );

  // ── Creating a collection: one way for every place (SPEC_DEEP_AUDIT.md,
  // Е6.2). The sidebar's row, the window of the closed sidebar and of the
  // collection switcher, Enter in the filter, `Create collection` in an element's
  // or the selection's picker, and a new element from dragged media or text all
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
      if (contents?.type === "element" || contents?.type === "elements") {
        await attachElementsToTag(
          contents.type === "element" ? [contents.slug] : contents.slugs,
          channel.tag,
        );
      } else if (contents?.type === "media_asset") {
        try {
          const element = await createMediaAssetElement({
            source_slug: contents.payload.asset.source_slug,
            media_ref: contents.payload.asset.media_ref,
            target_tag: channel.tag,
          });
          invalidateRoutesForTags(element.tags);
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
          const element = await extractTextSelection({
            source_slug: payload.sourceSlug,
            target_tag: channel.tag,
            selected_text: payload.selectedText,
            first_markdown_block_start: payload.firstMarkdownBlockStart,
            first_markdown_block_end: payload.firstMarkdownBlockEnd,
            source_body_hash: payload.sourceBodyHash,
            source_range: payload.sourceRange ?? null,
          });
          invalidateRoutesForTags(element.tags);
        } catch (err) {
          setSelectionElementError(err instanceof Error ? err.message : "Could not create an element from this selection.");
        }
      }
      await reloadAllSnapshots();
      return channel;
    },
    [attachElementsToTag, invalidateRoutesForTags, reloadAllSnapshots],
  );
  const createCollection = useCallback(
    async (name: string, contents: PendingCreateChannelDrop | null): Promise<ChannelDto> => (
      fillCollection(await createChannel(name), contents)
    ),
    [fillCollection],
  );

  /// A collection with no name typed, the first free untitled one, holding
  /// `contents` (decisions of 16.11.2026: `+` with an empty filter, an element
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

  // ⇧⌘N and ⇧⌘O act anywhere on the page but in a layer above it: a dialog, a
  // menu, the search window (SPEC_KEYBOARD.md, «Global»). The image preview
  // has its own way with them (the keydown handler).
  const newCollectionAction = useCallback((at: KeyboardPlace): CommandAct | null => (
    isDetailShortcutBlockedTarget(at.target) ? null : () => beginCreateCollection(true)
  ), [beginCreateCollection]);
  const switchSpaceAction = useCallback((at: KeyboardPlace): CommandAct | null => (
    isDetailShortcutBlockedTarget(at.target) ? null : () => { void handleSwitchVault(); }
  ), [handleSwitchVault]);
  // ⌘K over the open element opens its top menu, not over one that leaves. The
  // text keeps the chord until ЛВ5 is decided (SPEC_EDITING.md, ЛВ5); a button or
  // a row of the panel has the `related` commands, which exclude the element's
  // (СК9); a sidebar row holding the keyboard has its own menu (М5).
  const elementMenuAction = useCallback((at: KeyboardPlace): CommandAct | null => {
    if (!selectedElement || at.sidebarHolds) return null;
    const target = at.target;
    if (isEditableKeyboardTarget(target) || isDetailShortcutBlockedTarget(target)) return null;
    if (target instanceof Element && (isPanelButton(target) || isPanelRowItem(target))) return null;
    return () => setDetailMenuOpenRequestSequence((current) => current + 1);
  }, [selectedElement]);
  pageCommandsRef.current = { newCollectionAction, switchSpaceAction, elementMenuAction };

  // A place or an element opened from the sidebar over the feed closes it after the
  // move, however it was opened: it hides what was opened (SPEC_NARROW_WINDOW.md, У6;
  // user's decision of 29.12.2026 for the one shown for the keyboard). Beside the feed
  // nothing closes, and there the one shown for the keyboard goes as the focus leaves
  // it (SPEC_KEYBOARD.md, М8).
  const closeSidebarOverFeed = useCallback((byKey = false) => {
    if (!sidebarNarrow) return;
    setSidebarOpenedForKeyboard(false);
    closeSidebarOverlay(byKey);
  }, [closeSidebarOverlay, sidebarNarrow]);

  const activateSidebarSearchNavigationRow = useCallback((rowKey: string | null) => {
    if (!rowKey) return;
    const route = sidebarRowKeyToRoute(rowKey);
    if (!route) return;
    // A key's move: the list's scroll and the closing stand at once
    // (SPEC_MOTION_LEVELS.md, С2, С10).
    navigate(route, { state: MOVED_BY_KEY_STATE });
    // Enter in the filter goes to the collection like a click on its row (У11).
    closeSidebarOverFeed(true);
  }, [closeSidebarOverFeed, navigate]);

  // ⌘-click, the row's menu, renaming and a new collection never reach here.
  // The element's window closes as the route lands, the new feed under it
  // (SPEC_ELEMENT_PEEK.md, О11).
  const handleSidebarNavClick = useCallback(() => {
    if (detailViewRef.current !== "peek") handleDetailClose();
    closeSidebarOverFeed();
  }, [closeSidebarOverFeed, handleDetailClose]);
  // The row of the place the feed stands on, pressed over an open element: no
  // move, the element closes as by its ×.
  const handleSidebarElementClose = useCallback(() => {
    handleDetailClose();
    closeSidebarOverFeed();
  }, [closeSidebarOverFeed, handleDetailClose]);
  const handleSidebarSameClick = useCallback(() => {
    handleScrollToTop();
    closeSidebarOverFeed();
  }, [closeSidebarOverFeed, handleScrollToTop]);
  const handleSidebarOpenElement = useCallback((element: IndexedElement) => {
    openDetailElement(element);
    closeSidebarOverFeed();
  }, [closeSidebarOverFeed, openDetailElement]);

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
    // shows it on top. An open element stays out of both: its connections change
    // on a row.
    const name = sidebarSearchQuery.trim();
    if (!name) return;
    // ⌘↵ opens the collection called that in a new tab, ⇧⌘↵ in a new window, as
    // ⌘↵ on its row does; a new name has nothing to open, and making it is no
    // opening (SPEC_KEYBOARD.md, «Открыть в новой вкладке и в новом окне»).
    const elsewhere = commandPressed("open-in-new-tab", event.nativeEvent)
      ? "tab"
      : commandPressed("open-in-new-window", event.nativeEvent) ? "window" : null;
    event.preventDefault();
    event.stopPropagation();
    const lowered = name.toLowerCase();
    const existing = orderedTags.find(
      (tc) => tc.tag.toLowerCase() === lowered || collectionRefLabel(tc.tag).toLowerCase() === lowered,
    );
    if (elsewhere !== null) {
      const route = existing ? sidebarRowKeyToRoute(`tag:${existing.tag}`) : null;
      if (route && tabPage && !event.repeat) handleOpenRouteElsewhere(route, elsewhere === "window");
      return;
    }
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
    handleOpenRouteElsewhere,
    orderedTags,
    sidebarKeyboardFocus,
    sidebarSearchHasValue,
    sidebarSearchQuery,
    tabPage,
  ]);

  // ── Element drag-to-tag (dnd-kit) ──────────────────────────────────────────

  const handleElementsDrop = useCallback(
    async (slugs: string[], tag: string) => {
      await attachElementsToTag(slugs, tag);
      await reloadAllSnapshots();
    },
    [attachElementsToTag, reloadAllSnapshots],
  );

  /// Elements let go over this page, dragged in it or in another window: what
  /// their caption said, and nothing else (SPEC_DRAG_ACTIONS.md, ДП11).
  const performElementDrop = useCallback(({ target, action }: PageDrop, slugs: string[], fromVault: string | null) => {
    const collection = target.kind === "collection" ? target.tag : null;
    switch (action) {
      case "connect":
        if (collection !== null) void handleElementsDrop(slugs, collection);
        return;
      case "new_collection": {
        const [first] = slugs;
        if (first === undefined) return;
        void createUntitledCollection(slugs.length > 1 ? { type: "elements", slugs } : { type: "element", slug: first });
        return;
      }
      case "copy_to_space":
        // Copies of them here, in the collection of the row or of the open
        // feed under the point, else in the space (SPEC_OUTSIDE_WINDOW.md,
        // «Копия в другое пространство»).
        if (fromVault !== null) void copyHere(fromVault, slugs, collection);
        return;
      case "open_in_new_window":
        openDroppedElements().catch((error: unknown) => logTabBarFailure("open a new window", error));
        return;
      // A bar's drops are the backend's, a new element is made of a picture or
      // a text, and the rest change nothing.
      case "open_in_new_tab":
      case "open_in_new_tabs":
      case "create_element":
      case "connected":
      case null:
    }
  }, [createUntitledCollection, handleElementsDrop]);
  performElementDropRef.current = performElementDrop;

  const handleMediaAssetDrop = useCallback(
    async (payload: MediaAssetDragPayload, tag: string) => {
      try {
        await createMediaAssetElement({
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

  const handleMediaAssetCreateElement = useCallback(
    async (asset: MediaAssetRef, tag: string) => {
      try {
        await createMediaAssetElement({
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

  // The new element's own failure stays in its menu, which waits for it.
  const handleMediaAssetCreateChannelAndElement = useCallback(
    async (asset: MediaAssetRef, tag: string) => {
      const channel = await createCollection(tag, null);
      await handleMediaAssetCreateElement(asset, channel.tag);
    },
    [createCollection, handleMediaAssetCreateElement],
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
    async (slug: string, videoId: string) => {
      await deleteSourceVideo(slug, videoId);
      await reloadAllSnapshots();
    },
    [reloadAllSnapshots],
  );

  // The shell already wrote the file and the element; the views only reload.
  const handleSourceVideoDownloaded = useCallback(async () => {
    invalidateRouteSnapshots();
    scheduleRefresh({
      grid: true,
      taxonomy: true,
      previews: true,
    }, 0, { force: true });
    window.dispatchEvent(new Event("vault-refreshed"));
  }, [invalidateRouteSnapshots, scheduleRefresh]);

  const handleMediaAssetRemoveFromElement = useCallback(
    async (asset: MediaAssetRef) => {
      await removeMediaAssetFromElement({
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
          first_markdown_block_start: payload.firstMarkdownBlockStart,
          first_markdown_block_end: payload.firstMarkdownBlockEnd,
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

  const handleTextSelectionCreateChannelAndElement = useCallback(
    async (payload: MineTextSelectionDragPayload, tag: string) => {
      const channel = await createCollection(tag, null);
      await handleTextSelectionDrop(payload, channel.tag);
    },
    [createCollection, handleTextSelectionDrop],
  );

  const handleTextSelectionDelete = useCallback(
    async (payload: MineTextSelectionDragPayload) => {
      try {
        const element = await deleteTextSelection({
          source_slug: payload.sourceSlug,
          selected_text: payload.selectedText,
          first_markdown_block_start: payload.firstMarkdownBlockStart,
          first_markdown_block_end: payload.firstMarkdownBlockEnd,
          source_body_hash: payload.sourceBodyHash,
        });
        setSelectedElement((current) => (
          current?.slug === element.slug ? element : current
        ));
        setSelectedElementTags(element.tags);
      } catch (err) {
        console.error("Failed to delete text selection:", err);
        throw err;
      }
      await reloadAllSnapshots();
    },
    [reloadAllSnapshots],
  );

  /// Ends the element part of a drag; an element read still on its way draws nothing.
  const clearElementDrag = useCallback(() => {
    elementDragSequenceRef.current += 1;
    setElementDragSourceTag(undefined);
    setActiveDragElements([]);
    setElementDragActive(false);
  }, []);

  const handleDndStart = useCallback(
    (event: DragStartEvent) => {
      // What was let go last is on its way out no longer.
      dragHandRef.current?.stop();
      setPageLeaving(null);
      releaseLandingTarget(0);
      const id = String(event.active.id);
      const data = event.active.data.current as ({
        type?: string;
        slug?: string;
        element?: LightElement;
      } & Partial<ElementDragData> & Partial<MediaAssetDragPayload> & Partial<MineTextSelectionDragPayload>) | undefined;
      const { activatorEvent } = event;
      const press = activatorEvent instanceof MouseEvent
        ? { x: activatorEvent.clientX, y: activatorEvent.clientY }
        : { x: 0, y: 0 };
      if (data?.type === "media_asset") {
        pageDrag.begin({ cargo: { kind: "piece" }, press, feedTakes: false });
        mediaFileOutRef.current = false;
        setMediaFileOut(false);
        setDragLift(DRAG_LIFT_BY_CORNER);
        setActiveDragMediaAsset({
          src: data.imageSrc ?? "",
        });
        clearElementDrag();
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
        pageDrag.begin({ cargo: { kind: "piece" }, press, feedTakes: false });
        setDragLift(DRAG_LIFT_BY_CORNER);
        setActiveDragTextSelection({
          selectedText: textSelectionPayload.selectedText,
        });
        clearElementDrag();
        setActiveDragTag(null);
        setActiveDragMediaAsset(null);
        setOverlayDressing("point");
        return;
      }
      if (id.startsWith("tag:")) {
        setActiveDragTag(id.slice(4));
        clearElementDrag();
        setActiveDragMediaAsset(null);
        setActiveDragTextSelection(null);
        setOverlayDressing("row");
      } else {
        if (data?.type === "element") {
          data.clearSelectionOnDragStart?.();
        }
        const sequence = elementDragSequenceRef.current + 1;
        elementDragSequenceRef.current = sequence;
        const grabbed = data?.type === "element" && data.slug ? data.slug : id;
        const sourceTag = data?.type === "element" ? data.sourceTag : undefined;
        const sourceRow = data?.type === "element" ? data.sourceRow : undefined;
        const dragSlugs = resolveElementDragSlugs(id, data);
        const dragElements = resolveElementDragElements(id, data, elements);
        setElementDragSlug(grabbed);
        setElementDragSlugs(dragSlugs);
        setElementDragNumber(sequence);
        setElementDragPress(press);
        setElementDragSourceTag(sourceTag);
        setDragLift(dragLiftOf(activatorEvent));
        pageDrag.begin({
          cargo: { kind: "elements", connected: collectionsOfAll(dragSlugs, dragElements, sourceTag), copy: false },
          press,
          homeSlug: sourceRow === undefined ? grabbed : undefined,
          homeRow: sourceRow,
          feedTakes: isSidebarThumbnailDragId(id),
        });
        setActiveDragElements(dragElements);
        setElementDragActive(true);
        setActiveDragTag(null);
        setActiveDragMediaAsset(null);
        setActiveDragTextSelection(null);
        setOverlayDressing("point");
        // A sidebar thumbnail carries only its slug. Its element is the feed's
        // when the feed holds it; otherwise it is read now, and the overlay
        // shows it once it lands, unless the drag is over by then
        // (SPEC_FRONTEND.md, «Перетаскивание миниатюры»).
        const slug = data?.type === "element" ? data.slug : undefined;
        if (dragElements.length === 0 && slug) {
          void getElement(slug)
            .then((element) => {
              if (!element || elementDragSequenceRef.current !== sequence) return;
              setActiveDragElements([lightElementFromIndexed(element)]);
            })
            .catch((error: unknown) => {
              console.error("Failed to read the dragged element:", error);
            });
        }
      }
    },
    [elements, clearElementDrag, pageDrag, releaseLandingTarget],
  );

  const handleDndEnd = useCallback(
    (event: DragEndEvent) => {
      // Its release came: over the row of a dragged thumbnail its click would
      // follow the row's link.
      ignoreDropClick();
      // What the caption said: the drop does that and nothing else.
      const leaving = pageDrag.leaving(asksBeforeOpening(elementDragSlugs.length));
      const drop = pageDrag.end();
      // The picture went out as its file: AppKit's session took the drop.
      const mediaOut = mediaFileOutRef.current;
      mediaFileOutRef.current = false;
      setMediaFileOut(false);
      clearElementDrag();
      setActiveDragTag(null);
      setActiveDragMediaAsset(null);
      setActiveDragTextSelection(null);
      const { active, over } = event;
      if (mediaOut) return;
      const activeId = String(active.id);
      const landsMs = leaving === null ? 0 : dragLandingMs(leaving.into);
      const activeData = active.data.current as ({
        type?: string;
        slug?: string;
      } & Partial<ElementDragData> & Partial<MediaAssetDragPayload> & Partial<MineTextSelectionDragPayload>) | undefined;
      const { action, target } = drop;
      if (activeData?.type === "media_asset") {
        const payload = activeData as MediaAssetDragPayload;
        setPageLeaving(leaving);
        holdLandingTarget(drop);
        releaseLandingTarget(landsMs);
        if (action === "new_collection") void createUntitledCollection({ type: "media_asset", payload });
        else if (action === "create_element" && target.kind === "collection") void handleMediaAssetDrop(payload, target.tag);
        return;
      }
      const textSelectionPayload = activeData?.type === "text_selection"
        ? activeData as MineTextSelectionDragPayload
        : activeId.startsWith("text-selection:")
          ? getActiveMineTextSelectionDragPayload()
          : null;
      clearActiveMineTextSelectionDragPayload();
      if (textSelectionPayload) {
        setPageLeaving(leaving);
        holdLandingTarget(drop);
        releaseLandingTarget(landsMs);
        if (action === "new_collection") {
          void createUntitledCollection({ type: "text_selection", payload: textSelectionPayload });
        } else if (action === "create_element" && target.kind === "collection") {
          void handleTextSelectionDrop(textSelectionPayload, target.tag).catch((error) => {
            setSelectionElementError(error instanceof Error ? error.message : "Could not create an element from this selection.");
          });
        }
        return;
      }

      // Tag reorder in sidebar
      if (activeId.startsWith("tag:")) {
        const overId = over === null ? "" : String(over.id);
        if (overId.startsWith("tag:")) handleReorderTag(activeId.slice(4), overId.slice(4));
        return;
      }

      // Let go over a bar, another window or none, the elements are the
      // backend's, which took the drop (В86; SPEC_OUTSIDE_WINDOW.md, ПК4).
      const slugs = resolveElementDragSlugs(activeId, activeData);
      setPageLeaving(elementsDrawer === "outside" ? null : leaving);
      holdLandingTarget(drop);
      void letElementsGo().then((here) => {
        releaseLandingTarget(here ? landsMs : 0);
        if (!here) return;
        if (leaving !== null) landElements(leaving.into);
        performElementDrop(drop, slugs, null);
      });
    },
    [
      createUntitledCollection,
      clearElementDrag,
      elementDragSlugs.length,
      elementsDrawer,
      handleMediaAssetDrop,
      handleReorderTag,
      handleTextSelectionDrop,
      holdLandingTarget,
      letElementsGo,
      pageDrag,
      performElementDrop,
      releaseLandingTarget,
    ],
  );

  const resetDrag = useCallback(() => {
    pageDrag.end();
    mediaFileOutRef.current = false;
    setMediaFileOut(false);
    clearElementDrag();
    setActiveDragTag(null);
    setActiveDragMediaAsset(null);
    setActiveDragTextSelection(null);
    clearActiveMineTextSelectionDragPayload();
  }, [clearElementDrag, pageDrag]);

  // Escape, a right press, or a cancel by the backend, with the button still down: its release is no click.
  const handleDndCancel = useCallback(() => {
    resetDrag();
    ignoreReleaseClick();
  }, [resetDrag]);

  // Over by a fresh press, whose click works as usual.
  const recoverStaleDrag = useCallback(() => {
    resetDrag();
    takeReleaseClick();
  }, [resetDrag]);

  const dragActive = elementDragActive
    || activeDragTag !== null
    || activeDragMediaAsset !== null
    || activeDragTextSelection !== null;
  useStaleDragRecovery(dragActive, recoverStaleDrag);
  useRightPressCancelsDrag(dragActive);

  // ── Element tag management (context menu) ───────────────────────────────────

  // One element's Connect or Disconnect. The answer says whether it was made:
  // a picker takes back the state it showed at once (Е6.3).
  const handleToggleTag = useCallback(
    async (slug: string, tag: string, hasTag: boolean): Promise<boolean> => {
      const applied = await applyMembership([slug], tag, !hasTag);
      await reloadAllSnapshots();
      return applied;
    },
    [applyMembership, reloadAllSnapshots],
  );

  // `Create collection` in an element's collection picker makes the collection's
  // page first, then connects the element to the collection that page is: a
  // collection exists only as its page, and a connect to a name without one
  // is refused (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К5 and К7).
  const handleCreateTagFromMenu = useCallback(
    async (requested: string, elementSlug: string) => {
      await createCollectionReporting(requested, { type: "element", slug: elementSlug });
    },
    [createCollectionReporting],
  );

  const handleLoadElementTags = useCallback(async (slugs: string[]) => {
    const entries = await Promise.all(
      slugs.map(async (slug) => {
        const element = await getElement(slug);
        return [slug, element?.tags ?? []] as const;
      }),
    );
    return new Map(entries);
  }, []);

  // The group selection's Connect and Disconnect: one command for all the
  // selected elements (Е6.1). The answer says whether it was made, so the
  // selection is cleared only after a Disconnect that was.
  const handleBatchSetTag = useCallback(
    async (slugs: string[], tag: string, connected: boolean): Promise<boolean> => {
      if (slugs.length === 0) return true;
      try {
        return await applyMembership(slugs, tag, connected);
      } finally {
        dropCachedRoutes();
        // The elements the command named are read at once; the collections and
        // the sidebar previews wait for more of a run of presses.
        void readFeedAfterOwnChange();
        scheduleRefresh({ taxonomy: true, previews: true }, BATCH_TAG_REFRESH_DELAY_MS);
      }
    },
    [applyMembership, dropCachedRoutes, readFeedAfterOwnChange, scheduleRefresh],
  );

  // The group selection's `Create collection`: the page first, then the
  // selected elements join the collection it is (К5 and К7).
  const handleCreateTagFromBatchMenu = useCallback(
    async (requested: string, slugs: string[]) => {
      await createCollectionReporting(requested, { type: "elements", slugs });
    },
    [createCollectionReporting],
  );

  // The group delete window (SPEC_GROUP_SELECTION.md, «Batch Delete»): one
  // batch, its media checked against the notes on disk. A failure rejects,
  // and the window, still open, shows it.
  const handleDeleteSelectedElements = useCallback<DeleteSelectionAction>(
    async (slugs, deleteUnusedMedia, offeredMedia) => {
      if (slugs.length === 0) return;
      // A new deletion hides the last one's notices.
      setDeleteKeptMedia(null);
      setDeleteElementError(null);
      try {
        // Exactly the files the window offered go (SPEC_DEEP_AUDIT.md, Е1.12).
        const outcome = await deleteElements(
          slugs,
          deleteUnusedMedia,
          offeredMedia.map((media) => media.path),
        );
        // The open element closes when it went with the selection.
        if (selectedElementRef.current && slugs.includes(selectedElementRef.current.slug)) {
          setSelectedElement(null);
          setSelectedElementAnchor(null);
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

  const handlePrepareDeleteSelectedElements = useCallback(
    (slugs: string[]): Promise<DeleteElementsPlan> => prepareDeleteElements(slugs),
    [],
  );

  const handleMergeSelectedElements = useCallback(
    async (orderedSlugs: string[]) => {
      if (orderedSlugs.length < 2) return;
      // The measurement of this merge, from the press on Merge to the feed
      // drawn again: one line in Mine.log (SPEC_ELEMENT_MERGE.md, «Замер
      // слияния»). It changes nothing the merge does or waits for.
      const pressed = performance.now();
      let timing: MergeTiming | null = null;
      let answered = pressed;
      setSelectedElement(null);
      setSelectedElementAnchor(null);
      try {
        timing = (await mergeElements(orderedSlugs)).timing;
      } catch (err) {
        console.error("Failed to merge selected elements:", err);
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

  const requestDeleteElement = useCallback((slug: string) => {
    // The last window's plan goes in the same render, so the new window
    // never shows it while its own is read.
    setDeletePlan(null);
    setDeletePlanError(null);
    setDeleteKeptMedia(null);
    setDeleteElementError(null);
    setDeleteTargetSlug(slug);
  }, []);

  const closeDeleteDialog = useCallback(() => {
    setDeleteTargetSlug(null);
  }, []);

  const performDeleteElement = useCallback(
    async (slug: string, deleteUnusedMedia: boolean, offeredMedia: DeleteElementMedia[]) => {
      // The open element closes when it is the one deleted. An element deleted from
      // a row over it (a related note, a search result) leaves it open.
      if (selectedElementRef.current?.slug === slug) {
        setSelectedElement(null);
        setSelectedElementAnchor(null);
      }
      // Optimistic notice for overlay-owned result sets (search): the row
      // disappears immediately; the later "vault-refreshed" confirms the
      // truth (and self-heals the list if the delete failed).
      window.dispatchEvent(new CustomEvent("element-deleted", { detail: { slug } }));
      try {
        // Exactly the files the window offered go (SPEC_DEEP_AUDIT.md, Е1.12).
        const outcome = await deleteElement(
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
        setDeleteElementError(errorMessage(err));
      }
      await reloadAllSnapshots();
    },
    [reloadAllSnapshots],
  );

  const confirmDeleteElement = useCallback(
    (deleteUnusedMedia: boolean) => {
      if (!deleteTargetSlug || !deletePlan || deletePlanError) return;
      const slug = deleteTargetSlug;
      closeDeleteDialog();
      void performDeleteElement(slug, deleteUnusedMedia, deleteUnusedMedia ? deletePlan.unused_media : []);
    },
    [closeDeleteDialog, deletePlan, deletePlanError, deleteTargetSlug, performDeleteElement],
  );

  const handleRenameElement = useCallback(
    async (element: LightElement | IndexedElement, newStem: string) => {
      const result = await renameElementFile(element.slug, newStem);
      // The editor's session of the note follows it before the open element
      // does (SPEC_EDITING.md, Л4.8).
      followNoteRename(result.old_slug, result.new_slug);
      await reloadAllSnapshots();
      const refreshed = await getElement(result.new_slug);
      if (refreshed) {
        setSelectedElement((current) => {
          if (!current || current.slug !== element.slug) {
            return current;
          }
          return refreshed;
        });
      } else {
        setSelectedElement((current) => {
          if (!current || current.slug !== element.slug) {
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
    (element: LightElement | IndexedElement, newStem: string) => checkElementRename(element.slug, newStem),
    [],
  );

  if (!vaultReady && !loadError) {
    return (
      // Under the tab bar, whose own separator is this page's top line (В43).
      <ChromeShell topEdge={!tabPage}>
        <ChromeRow as="header" separator="bottom"
          {...openingRowWindowDrag}
          // The row's fill is the top row's own (global.css, «The top row's
          // surface»).
          data-top-row-surface=""
        >
          {/* No traffic-light reserve: the window's buttons live in the tab
              bar above this page (SPEC_TABS.md, В43). The pane is the row's
              one part and takes the whole row. */}
          <div className="relative flex h-full flex-1 items-center justify-end pl-3" data-top-row-surface="">
            {/* A tab's settings menu lives in its window's tab bar (В43). */}
            {!tabPage && <AppSettingsButton onOpen={handleOpenSettings} />}
          </div>
        </ChromeRow>
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <p className="text-sm text-muted-foreground">Opening space…</p>
        </div>
      </ChromeShell>
    );
  }

  // An error takes the feed's place only when the feed has nothing to show:
  // with this route's elements on screen it is a notice over them and the elements
  // stay (SPEC_AUDIT_FIXES.md, Д2.2). A space that did not open has nothing
  // of its own to show, whatever an earlier space left in memory.
  const feedShowsElements = gridRouteSnapshotReady && activeElements.length > 0;
  const feedErrors = [
    { key: "indexing", title: "Indexing failed", message: indexingError, notice: indexingNotice },
    { key: "feed", title: "Could not read the feed", message: gridLoadError, notice: gridLoadNotice },
    { key: "collections", title: "Could not read collections", message: taxonomyLoadError, notice: taxonomyLoadNotice },
  ].flatMap(({ message, ...source }) => (message === null ? [] : [{ ...source, message }]));
  const blockingError = openError ?? (feedShowsElements ? null : feedErrors[0]?.message ?? null);
  const feedErrorNotices = openError !== null
    ? []
    : feedErrors.slice(feedShowsElements ? 0 : 1).filter(({ notice }) => notice.open);
  // The space's own notices show in its lead tab only (SPEC_TABS.md, В19);
  // a tab's errors are its own and show wherever they happened.
  const showIndexingNotice = lead && indexingNoticeVisible && indexingStep !== null;
  const showFirstElementMarker = lead && firstElementSlug !== null;
  // The space's iCloud conflicts are told by its lead tab, whatever the state
  // of the side menu (SPEC_ICLOUD_CONFLICTS.md, ВК10); the notice decides
  // itself whether it shows.
  const showConflictsNotice = lead && vaultReady;
  const showNotifications = showConflictsNotice
    || feedErrorNotices.length > 0
    || actionFailures.length > 0
    || selectionElementError !== null
    || deleteKeptMedia !== null
    || deleteElementError !== null
    || deleteCollectionFailure !== null
    || deleteCollectionKeptLinks !== null
    || showFirstElementMarker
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
        hotkey={commandById("switch-space").combo}
        onVaultSelected={(path) => {
          navigate("/", { replace: true });
          onVaultSelected(path);
        }}
        onOpenInNewTab={tabPage ? openSpaceInNewTab : undefined}
        surface="topChrome"
      />
      <div
        aria-hidden="true"
        className="h-full w-px shrink-0"
        // A line of the row (global.css, «The top row's surface»).
        data-top-row-line=""
        data-top-chrome-search-separator=""
      />
      <SidebarSearchDropTarget
        remoteOver={remoteSearchOver}
        className={[
          "flex h-full min-w-0 flex-1 items-center",
        ].filter(Boolean).join(" ")}
        // Empty, the field is chrome like the rest of the row; a query
        // gives it the table's surface (05.10.2026).
        data-top-row-surface={sidebarSearchHasValue ? "sidebar" : ""}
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
      totalElements={taxonomyLoaded ? totalElements : null}
      isDropDragging={
        elementDragActive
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
      onOpenElement={handleSidebarOpenElement}
      onOpenElementElsewhere={tabPage ? handleOpenElementElsewhere : undefined}
      onOpenElementMenu={openElementActionsMenu}
      hoverPreviewFrozen={elementPointMenuOpen}
      remoteDropRowKey={remoteDropRowKey}
      onToggleTag={handleToggleTag}
      onCreateAndAssign={handleCreateTagFromMenu}
      onRequestRename={handleRequestRename}
      onRequestDelete={requestDeleteElement}
      onNavClick={handleSidebarNavClick}
      onElementClose={handleSidebarElementClose}
      onScrollToTop={handleSidebarSameClick}
      keyboardNavigationFocus={sidebarKeyboardNavigationFocus}
      keyboardFocusRowKey={sidebarKeyboardFocus.rowKey}
      searchQuery={sidebarSearchQuery}
      linkedElementSlug={renderedLinkedElementSlug}
      linkedTags={renderedLinkedTags}
      onToggleLinkedTag={handleToggleTag}
      onBatchSetTag={handleBatchSetTag}
      detailChromeClosing={detailChromeClosing}
    />
  );

  // What ↵ does on the row under the keyboard's focus, as the bar names it (М6).
  const sidebarEnterName = sidebarKeyboardFocus.rowKey === null
    ? null
    : sidebarEnterLabel(sidebarKeyboardFocus.rowKey, sidebarKeyboardFocus.overElement, renderedLinkedTags);

  // ── The bottom bar (SPEC_KEYBOARD.md, «Доступность команд») ─────────────
  // An entry stands exactly while its command's key acts: each command's one
  // availability function says so, the same function its key's handler runs.
  // The feed, the open element and its panel offer theirs (src/lib/barCommands.ts);
  // the page's own come from the functions above. A sidebar row holds the
  // keyboard and its commands while it holds the focus (М6): no other part's
  // keys act then. Where the keyboard stands is read by the bar's own
  // component, so a move of the focus renders the bar and not the page
  // (src/components/BottomBarEntries.tsx; SPEC_MENU_WINDOW.md, МО71а).
  const sidebarBarOffers: BarOffers = sidebarKeyboardFocus.rowKey === null
    ? {}
    : {
      "sidebar-navigate": {},
      "sidebar-open": sidebarEnterName !== null && { run: () => sidebarKeyboardFocus.open(), name: sidebarEnterName },
      // Everything's row has no menu.
      "sidebar-menu": sidebarKeyboardFocus.rowKey !== SIDEBAR_ALL_ROW_KEY && { run: () => sidebarKeyboardFocus.openMenu(), command: "open-menu" },
      "sidebar-go": { run: () => sidebarKeyboardFocus.go() },
      "sidebar-unfocus": {
        run: () => sidebarKeyboardFocus.unfocus(),
        ...(sidebarSearchHasValue ? { name: "Clear" } : {}),
      },
    };

  // The bottom bar's commands: in the bar itself outside a narrow window,
  // in one row that scrolls sideways inside it in a narrow one (У13).
  const bottomBarEntries = (
    <BottomBarEntries
      newCollectionAction={newCollectionAction}
      switchCollectionAvailable={switchCollectionAvailable}
      elementMenuAction={elementMenuAction}
      sidebarOffers={sidebarBarOffers}
      sidebarShown={sidebarShown}
      sidebarNarrow={sidebarNarrow}
      hasSelection={hasSelection}
      hiddenBarEntries={hiddenBarEntries}
      onToggleSidebar={toggleSidebar}
      onFindElements={toggleSearchOverlay}
      onOpenSettings={handleOpenSettings}
      onEntriesDrawn={remeasureBottomBar}
    />
  );

  // The open element's body, in its window over the right part or as the full
  // page (SPEC_ELEMENT_PEEK.md, О8, О17): one element sized by its frame.
  const renderDetail = (
    element: LightElement | IndexedElement,
    isClosing: boolean,
    commandsActive: boolean,
  ) => (
    <Suspense fallback={null}>
      <DetailView
        element={element}
        scrollAnchor={selectedElementAnchor}
        vaultPath={vaultPath}
        thumbsRootPath={thumbsRootPath ?? undefined}
        isClosing={isClosing}
        topChromeMode="external"
        sizedBy="frame"
        onClose={handleDetailClose}
        onNavigate={handleDetailNavigate}
        tags={orderedTags}
        currentTag={currentTag}
        onToggleTag={handleToggleTag}
        onCreateAndAssign={handleCreateTagFromMenu}
        onRequestRename={handleRequestRename}
        onRequestDelete={requestDeleteElement}
        onCreateMediaAssetElement={handleMediaAssetCreateElement}
        onCreateChannelAndMediaAssetElement={handleMediaAssetCreateChannelAndElement}
        onRenameMediaAsset={handleMediaAssetRename}
        onRemoveMediaAssetFromElement={handleMediaAssetRemoveFromElement}
        onDeleteMediaAsset={handleMediaAssetDelete}
        onDeleteSourceVideo={handleSourceVideoDelete}
        onSourceVideoDownloaded={handleSourceVideoDownloaded}
        onOpenImagePreview={setImagePreview}
        onOpenRelatedNote={handleOpenRelatedNote}
        onOpenAuthorFeed={handleOpenAuthorFeed}
        onTextSelectionDrop={handleTextSelectionDrop}
        onCreateChannelAndTextSelectionElement={handleTextSelectionCreateChannelAndElement}
        onTextSelectionDelete={handleTextSelectionDelete}
        commandsActive={commandsActive}
        onTagsChanged={() => {
          void reloadAllSnapshots();
        }}
      />
    </Suspense>
  );

  /// What is dragged at the pointer; its size and its caption are the
  /// wrapper's (SPEC_DRAG_ACTIONS.md, ДП1, ДП7). A collection's row has none.
  let pointDragContent: ReactNode = null;
  if (activeDragElements.length > 0) {
    pointDragContent = (
      <DragElementStackPreview
        elements={renderedDragElements}
        width={dragLift.width}
        raised={dragLift.raised}
        thumbVersions={feedThumbVersions}
        vaultPath={vaultPath}
        thumbsRootPath={thumbsRootPath ?? undefined}
      />
    );
  } else if (activeDragMediaAsset?.src && !mediaFileOut) {
    pointDragContent = (
      // Single sizing owner: the img box. A max-h/max-w pair on an <img>
      // always yields an aspect-true box, so no object-fit is needed. The
      // frame is decoration only — it shrink-wraps the image (inline-flex)
      // and carries border/radius/shadow. Giving the frame its own max-*
      // double-constrains the geometry: the border eats into the clamped
      // box and background slivers leak around the image.
      <div className="pointer-events-none flex w-max overflow-hidden rounded-1 border border-border bg-background shadow-lg">
        <img
          src={activeDragMediaAsset.src}
          alt=""
          className="max-h-48 max-w-64"
          draggable={false}
        />
      </div>
    );
  } else if (activeDragTextSelection) {
    pointDragContent = (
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
    );
  }

  return (
    // Elements tell a preview still being built from a lost file (SPEC_ELEMENT_MEDIA_GEOMETRY.md).
    <PreviewsPendingContext.Provider value={previewsPending}>
    {/* Every collection picker of the tab checks a new name by the one rule
        (SPEC_DEEP_AUDIT.md, Е6.2). */}
    <CollectionNameCheckContext.Provider value={checkNewCollectionName}>
    <OpenElementElsewhereContext.Provider value={tabPage ? handleOpenElementElsewhere : null}>
    <OpenElementsElsewhereContext.Provider value={tabPage ? openElementsElsewhere : null}>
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
      // The sidebar over the feed lies over the whole page, from the top row
      // to the window's bottom (SPEC_NARROW_WINDOW.md, У4).
      className="relative"
    >
      {/* Top toolbar */}
      <ChromeRow as="header" separator="bottom"
        ref={setTopRowHost}
        // The whole row moves the window, its controls included (В88).
        {...topRowWindowDrag}
        // Every part of the row takes its fill by this one role (global.css,
        // «The top row's surface»).
        data-top-row-surface=""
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
            data-app-top-sidebar-segment=""
            // Empty while it collapses, the segment is a part of the row
            // itself; open, its row's parts and lines share it.
            data-top-row-surface={sidebarBesideOpenShown ? undefined : ""}
            className="flex h-full shrink-0 items-center overflow-hidden"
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
            {/* Its line parts space and place, and goes with the row it ends
                (11.10.2026): at rest collapsed the box is empty, 0 wide. */}
            {sidebarBesideOpenShown && <div aria-hidden="true" className="h-full w-px shrink-0" data-top-row-line="sidebar-edge" />}
          </div>
        )}
        <TopRowsSeen
          handover={elementHandover}
          byKey={topRowsByKey}
          view={detailView}
          entered={detailChromeEntered}
          element={renderedDetailElement}
          paneRef={topRowWrap.rowRef}
        >
        {(seenElementView, rowsByKey, rowPaneRef) => {
          const { detailElement: topRowDetailElement, placeReplaced } = topRowState(seenElementView);
          return (
        <div
          ref={rowPaneRef}
          data-top-row-surface=""
          data-motion-key={rowsByKey ? "" : undefined}
          className="relative flex h-full min-w-0 flex-1 items-center"
        >
          {/* The place's name: first in the row with the sidebar hidden,
              after the sidebar's segment beside it. While the row names no
              place (topRowPath.ts; user's decision of 11.11.2026), an open
              element's name full page or the element's window with the sidebar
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
            detailElement={topRowDetailElement}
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
            onRenameFile={handleRenameElement}
            onCheckFileName={handleCheckFileName}
            nameFieldRef={topRowNameFieldRef}
            onRequestDelete={requestDeleteElement}
            onDetailClose={handleDetailClose}
            onDetailCollapse={offersPeekCollapse(detailViewInputs) ? handlePeekCollapse : undefined}
            detailMenuOpenRequestSequence={detailMenuOpenRequestSequence}
            selectionActive={hasSelection}
            selectionHostRef={setSelectionCommandsHost}
          />
          {/* A tab's settings menu lives in its window's tab bar (В43). */}
          {!tabPage && <AppSettingsButton onOpen={handleOpenSettings} />}
        </div>
          );
        }}
        </TopRowsSeen>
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
            elementDragActive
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
        <div className="relative h-full bg-background" data-main-below-rows="">
        {blockingError !== null && (
          <div
            className="flex h-full items-center justify-center p-8"
            data-feed-error-element=""
          >
            <p className="text-sm text-destructive">{blockingError}</p>
          </div>
        )}
        <Routes>
          <Route
            element={
              <PageShell
                onSelectionChange={setHasSelection}
                onKeyboardFocusLeave={sidebarKeyboardFocus.enter}
                onKeyboardFocusReturnChange={reportFeedKeyboardFocus}
                selectionCommandsHost={selectionCommandsHost}
                elements={activeElements}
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
                elementDragActive={elementDragActive}
                detailOpen={Boolean(renderedDetailElement)}
                selectedElementSlug={renderedDetailElement?.slug ?? null}
                keyboardNavigationDisabled={gridKeyboardNavigationDisabled || sidebarKeyboardFocus.rowKey !== null}
                restoreFocusSlug={gridFocusRestore?.slug ?? null}
                restoreFocusSequence={gridFocusRestore?.sequence ?? 0}
                onElementClick={handleElementClick}
                onOpenElementElsewhere={tabPage ? handleOpenElementElsewhere : undefined}
                onOpenRouteElsewhere={tabPage ? handleOpenRouteElsewhere : undefined}
                onToggleTag={handleToggleTag}
                onCreateAndAssign={handleCreateTagFromMenu}
                onLoadElementTags={handleLoadElementTags}
                onBatchSetTag={handleBatchSetTag}
                onCreateAndAssignBatch={handleCreateTagFromBatchMenu}
                onPrepareDeleteSelectedElements={handlePrepareDeleteSelectedElements}
                onDeleteSelectedElements={handleDeleteSelectedElements}
                onMergeSelectedElements={handleMergeSelectedElements}
                onElementMenuOpenChange={handleElementMenuOpenChange}
                onRequestRename={handleRequestRename}
                onRequestDelete={requestDeleteElement}
                onColumnCountChange={handleColumnCountChange}
                hasMoreElements={hasMoreElements}
                loadingMoreElements={loadingMoreElements}
                onLoadMoreElements={loadMoreElements}
                onOpenElement={openDetailElement}
                onOpenElementMenu={openElementActionsMenu}
                hoverPreviewFrozen={elementPointMenuOpen}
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
            <Route index element={<AllElementsPage />} />
            <Route path="channel/:tag" element={<ChannelPage />} />
            <Route path="author/:author" element={<AuthorPage />} />
          </Route>
        </Routes>

        {/* A sidebar thumbnail's element joins the open collection when dropped
            on its feed or graph; an open element covers both. */}
        {currentTag !== undefined && !renderedDetailElement && (
          <OpenCollectionDropTarget tag={currentTag} remoteOver={remoteFeedOver} />
        )}


        <DeleteElementDialog
          open={deleteTargetSlug !== null}
          vaultPath={vaultPath}
          thumbsRootPath={thumbsRootPath ?? undefined}
          plan={deletePlan}
          error={deletePlanError}
          onOpenChange={(open) => {
            if (!open) closeDeleteDialog();
          }}
          onKeepMedia={() => confirmDeleteElement(false)}
          onDeleteMedia={() => confirmDeleteElement(Boolean(deletePlan?.unused_media.length))}
        />
        <OpenElementTabsDialog
          count={elementTabsAsked}
          onCancel={() => answerElementTabsAsked(false)}
          onConfirm={() => answerElementTabsAsked(true)}
        />
        <OpenElementTabsDialog
          count={placesAsked?.views.length ?? null}
          onCancel={() => answerPlacesAsked(false)}
          onConfirm={() => answerPlacesAsked(true)}
        />
        </div>
      </main>

      {/* Dev button styles: which style a switch turned on. */}
      <ButtonStyleNotice />

      {/* Keep Downloaded is advice about the space: its lead tab gives it (В19). */}
      {lead && <CloudRecommendation vaultPath={vaultPath} refreshToken={cloudAdviceToken} />}

      {showNotifications && (
        <NotificationAnchor>
          <div className="grid justify-items-end gap-2">
            {feedErrorNotices.map(({ key, title, message, notice }) => (
              <NoticePanel key={key} title={title} onClose={notice.dismiss}>
                <p className="text-sm text-destructive" data-feed-error-notice={key}>{message}</p>
              </NoticePanel>
            ))}
            <ActionFailureNotices failures={actionFailures} />
            {selectionElementError !== null && (
              // An action's failure, never the feed's state: a notice whether
              // or not the feed shows elements.
              <NoticePanel title="Could not create an element" onClose={() => setSelectionElementError(null)}>
                <p className="text-sm text-destructive" data-feed-error-notice="selection-element">
                  {selectionElementError}
                </p>
              </NoticePanel>
            )}
            {deleteKeptMedia !== null && (
              // This tab's own deletion: its notice shows here, lead or not.
              <DeleteKeptMediaNotice
                media={deleteKeptMedia}
                onClose={() => setDeleteKeptMedia(null)}
              />
            )}
            {deleteElementError !== null && (
              // The window closed on the press: the failure shows here, in
              // the tab that deleted, lead or not.
              <NoticePanel title={DELETE_ELEMENT_FAILED_TITLE} onClose={() => setDeleteElementError(null)}>
                <p className="text-sm text-destructive" data-delete-failed-notice="element">
                  {deleteElementError}
                </p>
              </NoticePanel>
            )}
            {deleteCollectionFailure !== null && (
              <NoticePanel
                title={DELETE_COLLECTION_FAILED_TITLE}
                onClose={() => setDeleteCollectionFailure(null)}
              >
                <p className="text-sm text-muted-foreground" data-delete-failed-summary="collection">
                  {deleteCollectionFailure.summary}
                </p>
                <p className="text-sm text-destructive" data-delete-failed-notice="collection">
                  {deleteCollectionFailure.error}
                </p>
              </NoticePanel>
            )}
            {deleteCollectionKeptLinks !== null && (
              <NoticePanel
                title={DELETE_COLLECTION_KEPT_LINKS_TITLE}
                onClose={() => setDeleteCollectionKeptLinks(null)}
              >
                <p className="text-sm text-muted-foreground" data-delete-kept-links="">
                  {deleteCollectionKeptLinksText(
                    deleteCollectionKeptLinks.label,
                    deleteCollectionKeptLinks.slugs,
                  )}
                </p>
              </NoticePanel>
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
            {showConflictsNotice && (
              // The editor's text that did not reach its note (SPEC_EDITING.md,
              // Л3.10): a notice of the space, so its lead tab gives it.
              <EditRecoveryNotice key={`${vaultPath}:edit-recovery`} />
            )}
            {showIndexingNotice && indexingStep !== null && (
              // The opening counts out loud in the corner (О13): one element,
              // notes and then previews.
              <IndexingProgress
                spaceName={vaultPath.replace(/\/+$/, "").split("/").pop() ?? vaultPath}
                step={indexingStep}
              />
            )}
            {showFirstElementMarker && firstElementSlug !== null && (
              <FirstElementMarkerNotice
                fileName={`${firstElementSlug.split("/").pop() ?? firstElementSlug}.md`}
                onReveal={() => {
                  revealInFinder(`${vaultPath}/${firstElementSlug}.md`);
                  setFirstElementSlug(null);
                }}
                onClose={() => setFirstElementSlug(null)}
              />
            )}
          </div>
        </NotificationAnchor>
      )}

      <RenameElementDialog
        open={renamingElement !== null}
        currentSlug={renamingElement?.slug ?? null}
        onOpenChange={(open) => {
          if (!open) {
            setRenamingElement(null);
          }
        }}
        onRename={async (currentSlug, newStem) => {
          const current =
            (selectedElement && selectedElement.slug === currentSlug ? selectedElement : null)
            ?? renamingElement;
          if (!current) {
            throw { kind: "element_not_found", slug: currentSlug } as const;
          }
          await handleRenameElement(current, newStem);
          setRenamingElement(null);
        }}
      />

      <SearchOverlay
        open={searchOverlayOpen}
        query={searchOverlayQuery}
        vaultPath={vaultPath}
        thumbsRootPath={thumbsRootPath ?? undefined}
        onQueryChange={setSearchOverlayQuery}
        onClose={() => setSearchOverlayOpen(false)}
        onOpenElement={handleSearchOverlayOpenElement}
        loadElementTags={handleLoadElementTags}
        tags={orderedTags}
        currentTag={currentTag}
        onToggleTag={handleToggleTag}
        onCreateAndAssign={handleCreateTagFromMenu}
        onRequestRename={setRenamingElement}
        onRequestDelete={requestDeleteElement}
        scrimHandedOver={searchOverlayOpen && searchScrimHandedOver}
      />
      <ElementPointMenuHost
        handleRef={elementPointMenuRef}
        vaultPath={vaultPath}
        tags={orderedTags}
        currentTag={currentTag}
        onToggleTag={handleToggleTag}
        onCreateAndAssign={handleCreateTagFromMenu}
        onRequestRename={handleRequestRename}
        onRequestDelete={requestDeleteElement}
        onOpenChange={setElementPointMenuOpen}
      />
    </div>{/* end body */}

        {/* SPEC_ELEMENT_PEEK.md: the open element, in its window over the
            right part, from the top rows' top to the bottom bar beside the
            sidebar (user's decision of 23.10.2026), or as the full page under
            the top row, one element on the way between them (О17). The window
            outlives its element while it leaves; the full page dissolves while
            the top rows fade (В1). */}
        <SeenElementView handover={elementHandover} view={detailView}>
        {(seenElementView) => (
        <ElementPeekArea
          areaRef={peekAreaRef}
          top={topRowHost}
          sides={mainRef}
          onWidth={handlePeekAreaWidth}
          fullPage={seenElementView === "full"}
          // The full page is out of reach under the sidebar over the feed, as
          // the right part is (У6).
          inert={seenElementView === "full" && sidebarOverlay.open}
        >
        <ElementPeek
          element={selectedElement ?? (closingDetailFullPage ? closingDetailElement : null)}
          view={detailView}
          opening={peekOpening}
          exit={peekExit}
          placeReady={gridRouteSnapshotReady}
          areaRef={peekAreaRef}
          onClose={handleDetailClose}
          onReopen={openDetailElement}
          onHandOver={handleElementHandOver}
        >
          {(element) => (
            <SeenElementView handover={elementHandover} view={detailView}>
            {(seenElementView) => (
            // The header stands above the element, which fills the rest (О9).
            // As the full page the element has no header: the page's top row
            // heads it. The element keeps its place in the tree either way.
            <div className="absolute inset-0 flex flex-col">
              {seenElementView !== "full" && <ElementPeekPlate
                element={element}
                vaultPath={vaultPath}
                tags={orderedTags}
                currentTag={currentTag}
                onToggleTag={handleToggleTag}
                onCreateAndAssign={handleCreateTagFromMenu}
                onRequestRename={handleRequestRename}
                onRequestDelete={requestDeleteElement}
                onRenameFile={handleRenameElement}
                onCheckFileName={handleCheckFileName}
                nameFieldRef={peekNameFieldRef}
                onExpand={handlePeekExpand}
                fullPageOffersWindow={detailAreaHolds}
                onClose={handleDetailClose}
                menuOpenRequestSequence={detailMenuOpenRequestSequence}
              />}
              {/* The window fades its content itself (О11): the element stays
                  drawn while it leaves. The full page dissolves on its own. */}
              <div
                className="relative min-h-0 flex-1"
                style={seenElementView === "full" ? FULL_PAGE_BODY_STYLE : undefined}
              >
                {/* The keys are the open element's while it is open; a window
                    that leaves keeps its element drawn and takes its keys
                    away (SPEC_ELEMENT_PEEK.md, О11), as a dissolving full page
                    does. */}
                {renderDetail(
                  element,
                  seenElementView === "full" && detailChromeClosing,
                  selectedElement?.slug === element.slug,
                )}
              </div>
            </div>
            )}
            </SeenElementView>
          )}
        </ElementPeek>
        </ElementPeekArea>
        )}
        </SeenElementView>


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
          // The bar moves the window, its commands included (В88). The row
          // of a narrow window scrolls by the wheel, which no press takes
          // (SPEC_NARROW_WINDOW.md, У13).
          {...bottomBarWindowDrag}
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
            onElementsCreated={() => {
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
            <ChromeRow separator="bottom" data-top-row-surface="" {...overlayRowWindowDrag}>
              {/* Over the feed the space switcher lives here alone (У12). */}
              <div className="flex h-full min-w-0 flex-1 items-center overflow-hidden">
                {renderSidebarFilterRow()}
                {/* The sidebar's own line, as beside the feed. */}
                <div aria-hidden="true" className="h-full w-px shrink-0" data-top-row-line="sidebar-edge" />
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
      dropAnimation={overlayDressing === "row"
        ? tagRowDropAnimation()
        : pageLeaving && (() => dragHandRef.current?.land(pageLeaving.into))}
      modifiers={overlayDressing === "row"
        ? TAG_ROW_OVERLAY_MODIFIERS
        : dragLift === DRAG_LIFT_BY_CORNER ? POINT_OVERLAY_MODIFIERS : LIFTED_OVERLAY_MODIFIERS}
      style={{ pointerEvents: "none" }}
    >
      {pointDragContent !== null && (
        // Drawn outside, the page's element goes unseen and keeps its box
        // (SPEC_OUTSIDE_WINDOW.md, ПК2).
        <PageDragView drag={pageDrag} drawer={activeDragElements.length > 0 ? elementsDrawer : "page"} lift={dragLift} hand={holdDragHand}>
          {pointDragContent}
        </PageDragView>
      )}
      {activeDragTag && (
        <SidebarTagRowDragPreview
          label={collectionRefLabel(activeDragTag)}
          count={orderedTags.find((tc) => tc.tag === activeDragTag)?.count ?? 0}
          elements={channelPreviews.get(activeDragTag) ?? []}
          previewsPending={previewsPending}
        />
      )}
    </DragOverlay>
    </DndContext>
    </OpenElementsElsewhereContext.Provider>
    </OpenElementElsewhereContext.Provider>
    </CollectionNameCheckContext.Provider>
    </PreviewsPendingContext.Provider>
  );
}

// ─── Route context ─────────────────────────────────────────────────────────

interface RouteContext {
  elements: LightElement[];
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
  elementDragActive: boolean;
  detailOpen: boolean;
  selectedElementSlug: string | null;
  keyboardNavigationDisabled: boolean;
  restoreFocusSlug: string | null;
  restoreFocusSequence: number;
  onElementClick: (element: LightElement) => void;
  onOpenElementElsewhere?: (element: LightElement | IndexedElement, newWindow: boolean) => void;
  /** ⌘-click on a collection of the graph: its route in a new tab, with ⇧ in a
   *  new window (В82). */
  onOpenRouteElsewhere?: (to: string, newWindow: boolean) => void;
  onToggleTag: (slug: string, tag: string, hasTag: boolean) => void;
  onCreateAndAssign: (tag: string, elementSlug: string) => void;
  onLoadElementTags: (slugs: string[]) => Promise<Map<string, string[]>>;
  onBatchSetTag: (slugs: string[], tag: string, connected: boolean) => MembershipAnswer;
  onCreateAndAssignBatch: (tag: string, slugs: string[]) => void | Promise<unknown>;
  onPrepareDeleteSelectedElements: (slugs: string[]) => Promise<DeleteElementsPlan>;
  onDeleteSelectedElements: DeleteSelectionAction;
  onMergeSelectedElements: (orderedSlugs: string[]) => void | Promise<void>;
  onGroupSelectionStart?: () => void;
  onElementMenuOpenChange?: (slug: string, open: boolean) => void;
  onRequestRename: (element: LightElement | IndexedElement) => void;
  onRequestDelete: (slug: string) => void;
  onColumnCountChange: (count: number) => void;
  hasMoreElements: boolean;
  loadingMoreElements: boolean;
  onLoadMoreElements: (part?: { rest: boolean }) => void;
  onOpenElement: (element: LightElement | IndexedElement) => void;
  onOpenElementMenu: (element: LightElement | IndexedElement, point: { x: number; y: number }) => void;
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
  onSelectionChange: (hasSelection: boolean) => void;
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

/// The open collection's feed or graph as a drop target for the element of a
/// sidebar thumbnail (SPEC_FRONTEND.md, «Бросок миниатюры в открытую
/// коллекцию»). It covers the right part of the window, lets the pointer
/// through, and is off for every other drag. While the element is over it, it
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

function AllElementsPage() {
  const ctx = useRouteCtx();
  if (ctx.viewMode === "graph") {
    return (
      <GraphView
        currentCollection={undefined}
        vaultPath={ctx.vaultPath}
        thumbsRootPath={ctx.thumbsRootPath}
        loadedElements={ctx.elements}
        thumbVersions={ctx.thumbVersions}
        graphPreferences={ctx.graphPreferences}
        collectionEntry={ctx.graphCollectionEntry}
        hoverPreviewFrozen={ctx.hoverPreviewFrozen}
        selectedSlug={ctx.selectedElementSlug}
        detailOpen={ctx.detailOpen}
        onOpenElement={ctx.onOpenElement}
        onOpenElementElsewhere={ctx.onOpenElementElsewhere}
        onOpenRouteElsewhere={ctx.onOpenRouteElsewhere}
        onOpenElementMenu={ctx.onOpenElementMenu}
        onNavigateCollection={ctx.onNavigateCollection}
        onRenameCollection={ctx.onRenameCollection}
        onCheckCollectionName={ctx.onCheckCollectionName}
        onDeleteCollection={ctx.onDeleteCollection}
        acceptSnapshotRevision={ctx.acceptGraphRevision}
      />
    );
  }
  return <Grid {...ctx} elements={ctx.elements} />;
}

/** One author's elements: always a grid, no graph is drawn for them
 *  (SPEC_ELEMENT_ASSOCIATIONS.md, «Лента автора»). */
function AuthorPage() {
  const ctx = useRouteCtx();
  return <Grid {...ctx} elements={ctx.elements} />;
}

function ChannelPage() {
  const ctx = useRouteCtx();
  if (ctx.viewMode === "graph") {
    return (
      <GraphView
        currentCollection={ctx.currentTag}
        vaultPath={ctx.vaultPath}
        thumbsRootPath={ctx.thumbsRootPath}
        loadedElements={ctx.elements}
        thumbVersions={ctx.thumbVersions}
        graphPreferences={ctx.graphPreferences}
        collectionEntry={ctx.graphCollectionEntry}
        hoverPreviewFrozen={ctx.hoverPreviewFrozen}
        selectedSlug={ctx.selectedElementSlug}
        detailOpen={ctx.detailOpen}
        onOpenElement={ctx.onOpenElement}
        onOpenElementElsewhere={ctx.onOpenElementElsewhere}
        onOpenRouteElsewhere={ctx.onOpenRouteElsewhere}
        onOpenElementMenu={ctx.onOpenElementMenu}
        onNavigateCollection={ctx.onNavigateCollection}
        onRenameCollection={ctx.onRenameCollection}
        onCheckCollectionName={ctx.onCheckCollectionName}
        onDeleteCollection={ctx.onDeleteCollection}
        acceptSnapshotRevision={ctx.acceptGraphRevision}
      />
    );
  }
  return <Grid {...ctx} elements={ctx.elements} />;
}
