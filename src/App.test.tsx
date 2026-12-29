import { commandById, setCommandOverrides } from "@/lib/commandRegistry";
import { getFeedDisplay, reloadFeedDisplay, setFeedSort } from "@/lib/feedDisplay";
import { ELEMENT_VIEW_STORAGE_KEY, getElementView, reloadElementView, setElementView } from "@/lib/elementView";
import { recordPeekInput } from "@/lib/elementPeek";
import {
  GRAPH_PREFERENCES_STORAGE_KEY,
  reloadGraphPreferences,
  type GraphPreferences,
} from "@/lib/graphPreferences";
import { reportElementsRendered } from "@/lib/startup";
import { clearActionFailures } from "@/lib/actionFailures";
import { isTabVisible, setTabVisible } from "@/lib/tabVisibility";
import { TAB_VIEW_REPORT_DEBOUNCE_MS } from "@/lib/tabPage";
import { useThumbnailUpgrade } from "@/hooks/useThumbnailUpgrade";
import { sidebarWidthTransition } from "@/hooks/useSidebarResize";
import { useMemo, useState, type ReactNode } from "react";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { act, render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { MOTION_EXIT_MS, MOTION_SURFACE_MS } from "@/lib/motion";

/** The sidebar's width in Full: Поверхность, 200 ms on the response curve
 *  (SPEC_MOTION_LEVELS.md, С1). */
const SIDEBAR_WIDTH_TRANSITION = sidebarWidthTransition({ ms: MOTION_SURFACE_MS });
import { installMotionInput } from "@/lib/motionInput";
import { setMotionLevel } from "@/test/motionLevel";
import { MemoryRouter, Router, createPath, type Navigator, type To } from "react-router";
import { isTauri } from "@tauri-apps/api/core";

import type { ChannelDto, CollectionDeleted, DeleteElementMedia, DeleteElementOutcome, DeleteElementPlan, DeleteElementsOutcome, DeleteElementsPlan, DragAction, GridSnapshot, IndexedElement, LightElement, ScreenRect, SidebarLayout, SidebarOverlay, TabBootstrap, TabLocation, TabView, TaxonomySnapshot, VaultOpenResult } from "@/types";
import { App, AppWithVault } from "./App";
import { GRAPH_COLLECTION_ENTRY_STORAGE_KEY, reloadGraphCollectionEntry } from "@/lib/graphCollectionEntry";
import { APP_MAIN_MIN_WIDTH_PX, APP_MIN_WIDTH_PX } from "@/lib/appLayout";
import { SEARCH_OVERLAY_RECENT_LIMIT, SEARCH_OVERLAY_RESULT_LIMIT } from "@/components/SearchOverlay";
import { INDEXING_NOTICE_DELAY_MS } from "@/components/IndexingProgress";
import { indexedElement as completeIndexedElement, lightElement } from "@/test/elements";
import { feedPatchOf } from "@/test/feedBackend";
import { noteOwnFeedChange, takeOwnFeedChanges } from "@/lib/feedChanges";

// The search overlay shares the list_grid_elements command: recent mode passes
// SEARCH_OVERLAY_RECENT_LIMIT without a query, query mode passes a query string
// with SEARCH_OVERLAY_RESULT_LIMIT. Grid-load mocks must serve those calls
// without asserting the grid-load contract (offset 0 / limit multiple of 200 /
// no query) — a thrown assertion inside the mock surfaces as an unhandled
// rejection in whatever test is running when the overlay's async query lands,
// which is a flake. The signature is matched exactly on both fields so a grid
// regression that starts passing a query is NOT silently absorbed here
// (SEARCH_OVERLAY_RESULT_LIMIT equals GRID_PAGE_SIZE): a query-mode call must
// also carry the overlay's result limit, and a recent-mode call its recent
// limit, otherwise it falls through to the strict grid assertions.
function isSearchOverlayQuery(limit: number | undefined, query?: string): boolean {
  // The feed passes its order in the same position the search mock uses for
  // its text; an order is not a search.
  const searchText = query === "newest" || query === "oldest" ? undefined : query;
  return (
    (searchText !== undefined && limit === SEARCH_OVERLAY_RESULT_LIMIT) ||
    (searchText === undefined && limit === SEARCH_OVERLAY_RECENT_LIMIT)
  );
}

function gridSnapshot(
  elements: LightElement[],
  total = elements.length,
  hasMore = false,
  generation = 1,
): GridSnapshot {
  return { generation, elements, total_elements: total, has_more: hasMore };
}

const commandMocks = vi.hoisted(() => ({
  // The partial read of the feed (SPEC_FRONTEND.md, «Обновление ленты»).
  // Unless a test says otherwise it answers from what the feed's reads
  // returned last (`shownFeed`), as the index would.
  readFeedChanges: vi.fn(),
  shownFeed: { elements: [] as LightElement[], generation: 1 },
  getVaultPath: vi.fn<() => Promise<string | null>>(),
  openVault: vi.fn<(path: string) => Promise<VaultOpenResult>>(),
  startVaultSync: vi.fn<() => Promise<boolean>>(),
  recordStartupMilestone: vi.fn<(event: string) => Promise<void>>(),
  startStartupMaintenance: vi.fn<() => Promise<boolean>>(),
  sweepVaultThumbnails: vi.fn<() => Promise<number>>(),
  listGridElements: vi.fn<(tag?: string, offset?: number, limit?: number, query?: string) => Promise<GridSnapshot>>(),
  // Every place a feed read asked for, as sent: the mock above hears a
  // collection's tag (`undefined` on Everything and in an author's feed).
  gridPlaces: [] as TabLocation[],
  listElementAssociations: vi.fn(async (slug: string) => ({ generation: 1, slug, groups: [] })),
  createElementFile: vi.fn(async () => ({}) as IndexedElement),
  readClipboardPayload: vi.fn(async () => ({ kind: "empty" }) as const),
  listTaxonomySnapshot: vi.fn<() => Promise<TaxonomySnapshot>>(),
  createChannel: vi.fn<(tag: string) => Promise<ChannelDto>>(),
  createUntitledChannel: vi.fn<() => Promise<ChannelDto>>(),
  moveCollection: vi.fn(async (_tag: string, _after: string | null) => undefined),
  renameElementFile: vi.fn(),
  checkElementRename: vi.fn(),
  prepareDeleteElement: vi.fn<(slug: string) => Promise<DeleteElementPlan>>(),
  deleteElement: vi.fn<(slug: string, deleteUnusedMedia?: boolean, offeredMedia?: string[]) => Promise<DeleteElementOutcome>>(),
  prepareDeleteElements: vi.fn<(slugs: string[]) => Promise<DeleteElementsPlan>>(),
  deleteElements: vi.fn<(slugs: string[], deleteUnusedMedia: boolean, offeredMedia?: string[]) => Promise<DeleteElementsOutcome>>(),
  deleteChannel: vi.fn<(tag: string) => Promise<CollectionDeleted>>(),
  mergeElements: vi.fn<(orderedSlugs: string[]) => Promise<unknown>>(),
  getElement: vi.fn(),
  addTag: vi.fn(async (_slug: string, _tag: string) => undefined),
  removeTag: vi.fn(async (_slug: string, _tag: string) => undefined),
  setElementsMembership: vi.fn(async (_slugs: string[], _tag: string, _connected: boolean) => undefined),
  checkCollectionName: vi.fn(async (_oldTag: string | null, _name: string): Promise<string | null> => null),
  renameChannel: vi.fn(async (_oldTag: string, newTag: string) => ({ tag: newTag })),
  extractTextSelection: vi.fn(),
  deleteTextSelection: vi.fn(),
  openSettingsWindow: vi.fn<() => Promise<void>>(async () => {}),
  // The page as a tab (SPEC_TABS.md, «Команды»).
  getTabBootstrap: vi.fn<() => Promise<TabBootstrap | null>>(async () => null),
  reportTabView: vi.fn<(view: TabView) => Promise<void>>(async () => {}),
  reportTabHistory: vi.fn<(back: boolean, forward: boolean) => Promise<void>>(async () => {}),
  tabPainted: vi.fn<() => Promise<void>>(async () => {}),
  tabElementPainted: vi.fn<() => Promise<void>>(async () => {}),
  setWindowSidebar: vi.fn<(sidebar: SidebarLayout) => Promise<void>>(async () => {}),
  reportSidebarOverlay: vi.fn<(overlay: SidebarOverlay) => Promise<void>>(async () => {}),
  startWindowDrag: vi.fn<() => Promise<void>>(async () => {}),
  chromeDoubleClick: vi.fn<() => Promise<void>>(async () => {}),
  reportWindowSurface: vi.fn<(color: string) => Promise<void>>(async () => {}),
  newTab: vi.fn<(vaultId?: string) => Promise<void>>(async () => {}),
  activateAdjacentTab: vi.fn<(forward: boolean) => Promise<void>>(async () => {}),
  createMediaAssetElement: vi.fn(async (_input: unknown) => ({}) as IndexedElement),
  // Elements dragged past the window (SPEC_OUTSIDE_WINDOW.md, ПК8;
  // SPEC_DRAG_ACTIONS.md, ДП12, ДП13).
  elementDragHanded: vi.fn(async (_seq: number) => undefined),
  beginElementDrag: vi.fn(async (_seq: number, _begin: unknown) => undefined),
  updateElementDrag: vi.fn(async (_seq: number, _update: unknown) => undefined),
  endElementDrag: vi.fn(async (_seq: number) => undefined),
  reportElementAction: vi.fn(async (_seq: number, _action: DragAction | null, _into: ScreenRect | null) => undefined),
  elementDropIsHere: vi.fn(async () => true),
  elementDropLands: vi.fn(async (_into: ScreenRect | null) => undefined),
  openDroppedElements: vi.fn(async () => undefined),
  copyElementsHere: vi.fn(async (_vault: string, _slugs: string[], _collection: string | null) => ({ copied: [], failed: [] })),
}));

const sidebarResizeState = vi.hoisted(() => ({
  width: 300,
  collapsed: false,
  isResizing: false,
  widthAnimating: false,
  toggleCollapsed: vi.fn(),
  // The window's sidebar the app handed the hook last (SPEC_TABS.md, В56).
  windowSidebar: undefined as { width_px: number; collapsed: boolean } | null | undefined,
  // Whether the app says that layout came from the View menu (SPEC_MOTION_LEVELS.md, УД4, п. 1).
  windowChangeByKey: (() => false) as () => boolean,
}));

const clipboardWriteText = vi.hoisted(() => vi.fn<(text: string) => Promise<void>>());
// The folder dialog of ⇧⌘O (SPEC_KEYBOARD.md, «Global»).
const folderDialog = vi.hoisted(() => vi.fn<() => Promise<string | null>>(async () => null));
const selectVaultMock = vi.hoisted(() => vi.fn<(path: string) => Promise<void>>(async () => {}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: folderDialog }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: clipboardWriteText }));
const webClipboardWriteText = vi.fn<(text: string) => Promise<void>>();

vi.mock("@/lib/commands", () => ({
  cloudRecommendationState: vi.fn(async () => ({ due: false })),
  dismissCloudRecommendation: vi.fn(async () => null),
  listVaultConflictPaths: vi.fn(async (): Promise<string[]> => []),
  listVaultConflicts: vi.fn(async () => []),
  resolveVaultConflict: vi.fn(async () => undefined),
  firstElementMarkerPending: vi.fn(async () => false),
  spaceOnboardingPending: vi.fn(async () => true),
  completeFirstElementMarker: vi.fn(async () => null),
  getVaultPath: commandMocks.getVaultPath,
  getUnavailableVault: vi.fn(async () => null),
  listSpaces: vi.fn(async () => []),
  forgetUnavailableVault: vi.fn(async () => null),
  createElementFile: commandMocks.createElementFile,
  readClipboardPayload: commandMocks.readClipboardPayload,
  openVault: commandMocks.openVault,
  selectVault: selectVaultMock,
  startVaultSync: commandMocks.startVaultSync,
  recordStartupMilestone: commandMocks.recordStartupMilestone,
  startStartupMaintenance: commandMocks.startStartupMaintenance,
  sweepVaultThumbnails: commandMocks.sweepVaultThumbnails,
  // The read's reason goes to the log only and is not part of what the
  // tests hold the feed's reads to.
  // The page asks for the elements after a place in the feed's order (`after`:
  // the last element it holds). The tests' feeds are told by an element's number,
  // so the mock hears the number of elements before the page: the place's element
  // is the last one the feed's reads returned. The read's reason goes to the
  // log only and is not part of what the tests hold the feed's reads to.
  listGridElements: async (
    place: TabLocation,
    after: { saved_at: string; slug: string } | null,
    limit?: number,
    order?: string,
  ) => {
    commandMocks.gridPlaces.push(place);
    const offset = after === null
      ? 0
      : commandMocks.shownFeed.elements.findIndex((item) => item.slug === after.slug) + 1;
    const tag = place.kind === "collection" ? place.tag : undefined;
    const grid = await (order === undefined
      ? commandMocks.listGridElements(tag, offset, limit)
      : commandMocks.listGridElements(tag, offset, limit, order));
    if (grid) {
      commandMocks.shownFeed = {
        elements: offset ? [...commandMocks.shownFeed.elements, ...grid.elements] : grid.elements,
        generation: grid.generation,
      };
    }
    return grid;
  },
  listElementAssociations: commandMocks.listElementAssociations,
  readFeedChanges: commandMocks.readFeedChanges,
  searchGridElements: async (tag: string | undefined, query: string, limit: number) => {
    const grid = await commandMocks.listGridElements(tag, 0, limit, query);
    return {
      generation: grid.generation,
      search_generation: 1,
      elements: grid.elements,
      has_more: grid.has_more,
      next_cursor: null,
      cursor_reset: false,
    };
  },
  listTaxonomySnapshot: commandMocks.listTaxonomySnapshot,
  createChannel: commandMocks.createChannel,
  createUntitledChannel: commandMocks.createUntitledChannel,
  moveCollection: commandMocks.moveCollection,
  deleteChannel: commandMocks.deleteChannel,
  renameChannel: commandMocks.renameChannel,
  checkCollectionName: commandMocks.checkCollectionName,
  renameElementFile: commandMocks.renameElementFile,
  checkElementRename: commandMocks.checkElementRename,
  addTag: commandMocks.addTag,
  removeTag: commandMocks.removeTag,
  setElementsMembership: commandMocks.setElementsMembership,
  isCollectionNotFound: (error: unknown) => Boolean(error) && typeof error === "object"
    && (error as { kind?: unknown }).kind === "collection_not_found",
  prepareDeleteElement: commandMocks.prepareDeleteElement,
  deleteElement: commandMocks.deleteElement,
  prepareDeleteElements: commandMocks.prepareDeleteElements,
  deleteElements: commandMocks.deleteElements,
  mergeElements: commandMocks.mergeElements,
  getElement: commandMocks.getElement,
  extractTextSelection: commandMocks.extractTextSelection,
  deleteTextSelection: commandMocks.deleteTextSelection,
  openSettingsWindow: commandMocks.openSettingsWindow,
  getTabBootstrap: commandMocks.getTabBootstrap,
  reportTabView: commandMocks.reportTabView,
  reportTabHistory: commandMocks.reportTabHistory,
  tabPainted: commandMocks.tabPainted,
  tabElementPainted: commandMocks.tabElementPainted,
  setWindowSidebar: commandMocks.setWindowSidebar,
  reportSidebarOverlay: commandMocks.reportSidebarOverlay,
  startWindowDrag: commandMocks.startWindowDrag,
  chromeDoubleClick: commandMocks.chromeDoubleClick,
  reportWindowSurface: commandMocks.reportWindowSurface,
  newTab: commandMocks.newTab,
  activateAdjacentTab: commandMocks.activateAdjacentTab,
  createMediaAssetElement: commandMocks.createMediaAssetElement,
  elementDragHanded: commandMocks.elementDragHanded,
  beginElementDrag: commandMocks.beginElementDrag,
  updateElementDrag: commandMocks.updateElementDrag,
  endElementDrag: commandMocks.endElementDrag,
  reportElementAction: commandMocks.reportElementAction,
  elementDropIsHere: commandMocks.elementDropIsHere,
  elementDropLands: commandMocks.elementDropLands,
  openDroppedElements: commandMocks.openDroppedElements,
  copyElementsHere: commandMocks.copyElementsHere,
}));

vi.mock("@/lib/articleAudioDesktopGateway", () => ({
  desktopArticleAudioGateway: {
    getState: vi.fn(),
    generate: vi.fn(),
    remove: vi.fn(),
    setPosition: vi.fn(),
    resolvePlaybackSource: vi.fn(() => null),
    subscribe: vi.fn(async () => vi.fn()),
  },
}));

vi.mock("@/hooks/useSidebarResize", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/useSidebarResize")>();
  return {
  // The motion's values are the hook's own.
  ...actual,
  useSidebarResize: (
    windowSidebar: { width_px: number; collapsed: boolean } | null = null,
    overlaid = false,
    openForKeyboard = false,
    windowChangeByKey: () => boolean = () => false,
  ) => {
    sidebarResizeState.windowSidebar = windowSidebar;
    sidebarResizeState.windowChangeByKey = windowChangeByKey;
    const collapsed = sidebarResizeState.collapsed && !openForKeyboard;
    return {
      width: sidebarResizeState.width,
      collapsed,
      isResizing: sidebarResizeState.isResizing,
      widthAnimating: sidebarResizeState.widthAnimating,
      widthTransition: sidebarResizeState.widthAnimating ? actual.sidebarWidthTransition({ ms: MOTION_SURFACE_MS }) : "none",
      besideShown: !overlaid,
      // As the hook has it: open, or for the motion of a collapse.
      besideOpenShown: !overlaid && (!collapsed || sidebarResizeState.widthAnimating),
      startResize: vi.fn(),
      updateResize: vi.fn(),
      endResize: vi.fn(),
      toggleCollapsed: sidebarResizeState.toggleCollapsed,
    };
  },
  };
});

vi.mock("@/hooks/useThumbnailUpgrade", () => ({
  useThumbnailUpgrade: vi.fn(),
}));

vi.mock("@/hooks/useChannelPreviewsEvents", () => ({
  useChannelPreviewsEvents: () => ({
    channelPreviews: new Map(),
    refresh: vi.fn().mockResolvedValue(undefined),
    bumpThumbVersion: vi.fn(),
  }),
}));

vi.mock("@/components/VaultPicker", () => ({
  VaultPicker: () => <div>Vault Picker</div>,
}));

vi.mock("@/components/VaultSwitcher", () => ({
  VaultSwitcher: ({
    currentPath,
    surface = "actionBar",
    onOpenInNewTab,
  }: {
    currentPath: string;
    surface?: string;
    onOpenInNewTab?: (vaultId: string) => void;
  }) => (
    <>
      <button
        type="button"
        data-vault-switcher=""
        data-vault-switcher-surface={surface}
      >
        {currentPath.split("/").pop() ?? currentPath}
      </button>
      {onOpenInNewTab && (
        <button type="button" onClick={() => onOpenInNewTab("other-space-id")}>
          Open other space in a new tab
        </button>
      )}
    </>
  ),
}));

vi.mock("@/components/SidebarResizeHandle", () => ({
  SidebarResizeHandle: () => null,
}));

// The feed scrolled to its end: like the real Grid there, the mock asks for the
// next page whenever there is more and nothing is loading.
const gridScroll = vi.hoisted(() => ({ atEnd: false }));
/// How the mock feed answers the focus coming back from the sidebar.
const feedKeyboardFocus = vi.hoisted(() => ({
  take: vi.fn(() => true),
  release: vi.fn(),
}));

// The element thumbnails the Sidebar mock shows in its collection rows.
const sidebarMockState = vi.hoisted(() => ({
  thumbnails: [] as Array<{ tag: string; slug: string; dragId?: string; data?: Record<string, unknown> }>,
}));

vi.mock("@/components/Grid", async () => {
  const { useEffect, useState } = await vi.importActual<typeof import("react")>("react");
  const { useBarCommands } = await vi.importActual<typeof import("@/lib/barCommands")>("@/lib/barCommands");
  function MockGrid({
    elements,
    currentTag,
    location,
    routeSnapshotReady,
    detailOpen,
    keyboardNavigationDisabled,
    restoreFocusSlug,
    restoreFocusSequence,
    thumbVersions,
    onElementClick,
    onGroupSelectionStart,
    onSelectionChange,
    onKeyboardFocusLeave,
    onKeyboardFocusReturnChange,
    hasMoreElements,
    loadingMoreElements,
    onLoadMoreElements,
    vaultIndexing,
    restoreScrollAnchor,
    onScrollAnchorRestored,
    onScrollPositionChange,
    onCreateAndAssign,
    onCreateAndAssignBatch,
    onDeleteSelectedElements,
    onMergeSelectedElements,
    onBatchSetTag,
    onToggleTag,
    onRequestRename,
  }: {
    onMergeSelectedElements?: (orderedSlugs: string[]) => void | Promise<void>;
    onRequestRename?: (element: LightElement) => void;
    onBatchSetTag?: (slugs: string[], tag: string, connected: boolean) => void | Promise<unknown>;
    onToggleTag?: (slug: string, tag: string, hasTag: boolean) => void | Promise<unknown>;
    onCreateAndAssign?: (tag: string, elementSlug: string) => void | Promise<void>;
    onCreateAndAssignBatch?: (tag: string, slugs: string[]) => void | Promise<void>;
    onDeleteSelectedElements?: (
      slugs: string[],
      deleteUnusedMedia: boolean,
      offeredMedia: DeleteElementMedia[],
    ) => Promise<void>;
    restoreScrollAnchor?: { slug: string; offset_px: number } | null;
    onScrollAnchorRestored?: () => void;
    onScrollPositionChange?: (read: () => { slug: string; offset_px: number } | null) => void;
    elements: LightElement[];
    currentTag?: string;
    location?: TabLocation;
    routeSnapshotReady?: boolean;
    detailOpen?: boolean;
    keyboardNavigationDisabled?: boolean;
    restoreFocusSlug?: string | null;
    restoreFocusSequence?: number;
    thumbVersions?: ReadonlyMap<string, number>;
    onElementClick: (element: LightElement) => void;
    onGroupSelectionStart?: () => void;
    onSelectionChange?: (hasSelection: boolean) => void;
    onKeyboardFocusLeave?: () => boolean;
    onKeyboardFocusReturnChange?: (feed: typeof feedKeyboardFocus | null) => void;
    hasMoreElements?: boolean;
    loadingMoreElements?: boolean;
    onLoadMoreElements?: () => void;
    vaultIndexing?: boolean;
  }) {
    useEffect(() => {
      if (!gridScroll.atEnd || !hasMoreElements || loadingMoreElements || !onLoadMoreElements) return;
      onLoadMoreElements();
    }, [elements.length, hasMoreElements, loadingMoreElements, onLoadMoreElements]);
    useEffect(() => {
      onKeyboardFocusReturnChange?.(feedKeyboardFocus);
      return () => onKeyboardFocusReturnChange?.(null);
    }, [onKeyboardFocusReturnChange]);
    // The feed's bottom bar entries, as the real feed offers them: while its
    // keys act (src/lib/barCommands.ts).
    const [selection, setSelection] = useState(false);
    const [menuOffered, setMenuOffered] = useState(false);
    useEffect(() => {
      onSelectionChange?.(selection);
    }, [onSelectionChange, selection]);
    useEffect(() => () => onSelectionChange?.(false), [onSelectionChange]);
    const keysAct = !keyboardNavigationDisabled;
    useBarCommands({
      navigate: keysAct && elements.length > 0 && {},
      "element-menu": keysAct && menuOffered && { run: () => {}, command: "open-menu" },
      "clear-selection": keysAct && selection && { run: () => setSelection(false) },
    });
    return (
      <div>
        <button type="button" onClick={() => onKeyboardFocusLeave?.()}>
          Reach the feed's left edge
        </button>
        <div data-testid="grid">
          {`${location?.kind === "author" ? `author ${location.author}` : currentTag ?? "__all__"}:${elements.length}`}
        </div>
        <div data-testid="grid-indexing">{String(Boolean(vaultIndexing))}</div>
        <div data-testid="grid-scroll-restore">
          {restoreScrollAnchor ? `${restoreScrollAnchor.slug}:${restoreScrollAnchor.offset_px}` : "none"}
        </div>
        <button type="button" onClick={() => onScrollAnchorRestored?.()}>
          Finish scroll restore
        </button>
        <button
          type="button"
          onClick={() => onScrollPositionChange?.(() => ({ slug: "beta-element", offset_px: 12 }))}
        >
          Scroll feed
        </button>
        <div data-testid="grid-slugs">{elements.map((item) => item.slug).join(",")}</div>
        <button type="button" onClick={() => onLoadMoreElements?.()}>
          Load more elements
        </button>
        <div data-testid="grid-route-ready">{String(Boolean(routeSnapshotReady))}</div>
        <div data-testid="grid-detail-open">{String(Boolean(detailOpen))}</div>
        <div data-testid="grid-keyboard-disabled">{String(Boolean(keyboardNavigationDisabled))}</div>
        <div data-testid="grid-restore">{`${restoreFocusSlug ?? "none"}:${restoreFocusSequence ?? 0}`}</div>
        <div data-testid="grid-thumb-versions">
          {elements.map((item) => `${item.slug}=${thumbVersions?.get(item.slug) ?? 0}`).join(",")}
        </div>
        <div data-testid="grid-previews">{elements.map((item) => `${item.slug}:${item.preview_manifest ?? "none"}:${item.width ?? 0}`).join(",")}</div>
        <button type="button" onClick={() => onGroupSelectionStart?.()}>
          Start group selection
        </button>
        <button
          type="button"
          onClick={() => setSelection(true)}
        >
          Report selection
        </button>
        <button type="button" onClick={() => setMenuOffered(true)}>
          Report element menu
        </button>
        {/* `Create collection` in an element's picker and in the group selection's. */}
        <button type="button" onClick={() => void onCreateAndAssign?.("gamma", "alpha-element")}>
          Create gamma for alpha-element
        </button>
        <button
          type="button"
          onClick={() => void onCreateAndAssignBatch?.("gamma", ["alpha-element", "beta-element"])}
        >
          Create gamma for the selection
        </button>
        {/* The group selection's Disconnect and Connect, and one element's
            Connect in its picker, as Grid hands them on. */}
        <button
          type="button"
          onClick={() => {
            void Promise.resolve(onBatchSetTag?.(["alpha-element", "beta-element"], "alpha", false))
              .catch(() => undefined);
          }}
        >
          Disconnect the selection from alpha
        </button>
        <button
          type="button"
          onClick={() => {
            void Promise.resolve(onBatchSetTag?.(["alpha-element", "beta-element"], "beta", true))
              .catch(() => undefined);
          }}
        >
          Connect the selection to beta
        </button>
        <button
          type="button"
          onClick={() => {
            void Promise.resolve(onToggleTag?.("alpha-element", "beta", false)).catch(() => undefined);
          }}
        >
          Connect alpha-element to beta
        </button>
        {/* `Rename…` of the menu of a feed element. */}
        <button type="button" onClick={() => onRequestRename?.(element(1, "alpha-element"))}>
          Rename alpha-element in the feed
        </button>
        {/* The group delete window's `Delete`, which offered one file. */}
        <button
          type="button"
          onClick={() => {
            void onDeleteSelectedElements?.(
              ["alpha-element", "beta-element"],
              true,
              [{ path: "Media/photo.png", file_name: "photo.png", kind: "image", referenced_by: ["alpha-element"] }],
            ).catch(() => undefined);
          }}
        >
          Delete the selection with its media
        </button>
        {/* The merge window's `Merge` for the first two elements of the feed. */}
        <button
          type="button"
          onClick={() => {
            void Promise.resolve(onMergeSelectedElements?.(elements.slice(0, 2).map((item) => item.slug)))
              .catch(() => undefined);
          }}
        >
          Merge the first two elements
        </button>
        {elements.map((item) => (
          <div key={`${item.slug}-title`} data-testid={`grid-title-${item.slug}`}>
            {item.title ?? item.slug}
          </div>
        ))}
        {elements.map((item) => (
          <button key={item.slug} type="button" onClick={() => onElementClick(item)}>
            {`Open ${item.slug}`}
          </button>
        ))}
      </div>
    );
  }
  return { Grid: MockGrid };
});

vi.mock("@/components/GraphView", () => ({
  GraphView: ({
    currentCollection,
    graphPreferences,
    collectionEntry,
  }: {
    currentCollection?: string;
    graphPreferences: GraphPreferences;
    collectionEntry?: string;
  }) => (
    <div
      data-testid="graph-view"
      data-graph-preferences={JSON.stringify(graphPreferences)}
      data-collection-entry={collectionEntry}
    >
      {currentCollection ?? "__all__"}
    </div>
  ),
}));

vi.mock("@/components/Detail", async () => {
  const { useBarCommands, useKeyboardPlace } = await vi.importActual<typeof import("@/lib/barCommands")>("@/lib/barCommands");
  // The open element's `Close` on the bottom bar, as the real one offers it: while
  // it is the open one and no sidebar row holds the keyboard.
  function DetailCloseOffer({ active, onClose }: { active: boolean; onClose: (options?: { byKey?: boolean }) => void }) {
    const place = useKeyboardPlace();
    useBarCommands({
      "close-element": active && !place.sidebarHolds && { run: (source) => onClose({ byKey: source === "key" }) },
    });
    return null;
  }
  return {
  Detail: ({
    element,
    topChromeMode,
    onClose,
    onRequestRename,
    onRequestDelete,
    onOpenAuthorFeed,
    onOpenImagePreview,
    commandsActive,
  }: {
    element: LightElement | IndexedElement;
    topChromeMode?: "classic" | "external";
    onClose: (options?: { byKey?: boolean }) => void;
    onRequestRename: (element: LightElement | IndexedElement) => void;
    onRequestDelete: (slug: string) => void;
    onOpenAuthorFeed?: (author: string) => void;
    onOpenImagePreview?: (preview: { src: string; mediaRef: string | null; openedBy?: "pointer" | "keyboard" }) => void;
    commandsActive?: boolean;
  }) => (
    <div
      role="dialog"
      aria-label={`${element.slug}.md`}
      data-detail-root
      data-detail-top-chrome-mode={topChromeMode ?? "classic"}
    >
      <div data-testid="detail-title">{element.title ?? element.slug}</div>
      <DetailCloseOffer active={commandsActive !== false} onClose={onClose} />
      {/* The note's text in the editor: CodeMirror's contenteditable node. */}
      <div className="cm-content" contentEditable="true" role="textbox" aria-label="Text of the note" tabIndex={0} />
      {topChromeMode !== "external" && (
        <button type="button" onClick={() => onClose()}>
          Close
        </button>
      )}
      {/* Detail's own Escape, which closes by a key (SPEC_MOTION_LEVELS.md, В1). */}
      <button type="button" onClick={() => onClose({ byKey: true })}>
        Escape detail
      </button>
      <button type="button" onClick={() => onRequestDelete(element.slug)}>
        Delete detail
      </button>
      {/* A related note's row deletes another element. */}
      <button type="button" onClick={() => onRequestDelete("beta-element")}>
        Delete related note
      </button>
      {/* A related note's row renames another element. */}
      <button type="button" onClick={() => onRequestRename(indexedElement(2, "beta-element"))}>
        Rename related note
      </button>
      {/* The author heading of an association section. */}
      <button type="button" onClick={() => onOpenAuthorFeed?.("@kotecinho")}>
        Open author feed
      </button>
      {/* The element's picture opened by a key: the viewer stands at once. */}
      <button
        type="button"
        onClick={() => onOpenImagePreview?.({ src: "asset://localhost/photo.png", mediaRef: "photo.png", openedBy: "keyboard" })}
      >
        Open picture
      </button>
    </div>
  ),
  // Loaded ahead while Peek is the chosen view (SPEC_ELEMENT_PEEK.md, О12).
  preloadNoteEditor: () => Promise.resolve(),
  };
});

vi.mock("@/components/DropZone", () => ({
  DropZone: () => null,
}));

vi.mock("@/components/ActionButton", () => ({
  ActionButton: ({
    children,
    onClick,
    hotkey,
    isSelected,
  }: {
    children: ReactNode;
    onClick?: () => void;
    hotkey?: string;
    isSelected?: boolean;
  }) => (
    <button
      type="button"
      data-action-selected={isSelected ? "true" : undefined}
      onClick={onClick}
    >
      {hotkey ? `${hotkey} ` : null}
      {children}
    </button>
  ),
}));

vi.mock("@/components/Sidebar", async () => {
  const { Link } = await vi.importActual<typeof import("react-router")>("react-router");
  const { useDraggable, useDroppable } = await vi.importActual<typeof import("@dnd-kit/core")>("@dnd-kit/core");
  /// A collection row as the real one takes a drop: `tag:<name>`, marked for
  /// the pointer's hit test (`sidebarDropIdFromPoint`).
  function MockCollectionRow({ tag, children }: { tag: string; children: ReactNode }) {
    const { setNodeRef } = useDroppable({ id: `tag:${tag}` });
    return (
      <div ref={setNodeRef} id={`sidebar-row-${encodeURIComponent(`tag:${tag}`)}`} data-sidebar-row="" data-sidebar-row-key={`tag:${tag}`}>
        <MockCollectionRowHandle tag={tag} />
        {children}
      </div>
    );
  }
  /// What picks the row up for a sort, under the id the real sortable row
  /// drags by: `tag:<name>`.
  function MockCollectionRowHandle({ tag }: { tag: string }) {
    const { listeners, setNodeRef } = useDraggable({ id: `tag:${tag}` });
    return <span ref={setNodeRef} {...listeners} data-sidebar-mock-row-handle={tag} />;
  }
  /// A strip thumbnail as the real Sidebar drags it (Sidebar.test.tsx checks
  /// that shape): only the element's slug and the row's collection. `dragId`
  /// stands in another draggable under its own id, a feed element's, and
  /// `data` what that one carries.
  function MockThumbnail({ tag, slug, dragId, data }: { tag: string; slug: string; dragId?: string; data?: Record<string, unknown> }) {
    const { listeners, setNodeRef } = useDraggable({
      id: dragId ?? `sidebar-thumbnail:tag:${tag}:${slug}:0`,
      data: data ?? { type: "element", slug, sourceTag: tag, sourceRow: `tag:${tag}` },
    });
    return <span ref={setNodeRef} {...listeners} data-sidebar-mock-thumbnail={slug} />;
  }
  return {
    SidebarTagRowDragPreview: ({ label }: { label: string }) => <div data-sidebar-mock-row-preview="">{label}</div>,
    Sidebar: ({
      orderedTags,
      totalElements,
      searchQuery = "",
      topRow = null,
      isDropDragging = false,
      remoteDropRowKey = null,
      onDeleteTag,
      onCreateChannel,
      onNavClick,
      onElementClose,
      onOpenElementMenu,
      keyboardFocusRowKey = null,
      linkedElementSlug = null,
      linkedTags = [],
      onToggleLinkedTag,
      isCreatingChannel = false,
      isCreatingChannelByKey = false,
    }: {
      isCreatingChannel?: boolean;
      isCreatingChannelByKey?: boolean;
      onOpenElementMenu?: (element: LightElement, point: { x: number; y: number }) => void;
      keyboardFocusRowKey?: string | null;
      linkedElementSlug?: string | null;
      linkedTags?: string[];
      onToggleLinkedTag?: (slug: string, tag: string, hasTag: boolean) => void;
      orderedTags: Array<{ tag: string; count: number }>;
      totalElements: number;
      searchQuery?: string;
      topRow?: ReactNode;
      isDropDragging?: boolean;
      remoteDropRowKey?: string | null;
      onDeleteTag?: (tag: string) => void | Promise<void>;
      onCreateChannel?: (tag: string) => void | Promise<void>;
      onNavClick?: () => void;
      onElementClose?: () => void;
    }) => {
      const normalizedSearchQuery = searchQuery.trim().toLowerCase();
      const showEverything = !normalizedSearchQuery
        || "everything".includes(normalizedSearchQuery)
        || "__all__".includes(normalizedSearchQuery);

      return (
        <nav
          data-sidebar-mock=""
          data-sidebar-mock-drop-dragging={String(isDropDragging)}
          data-sidebar-mock-lit={remoteDropRowKey ?? undefined}
          data-sidebar-mock-keyboard-row={keyboardFocusRowKey ?? undefined}
          // The creation row and what opened it (SPEC_MOTION_LEVELS.md, С8).
          data-sidebar-mock-creating={isCreatingChannel ? (isCreatingChannelByKey ? "key" : "pointer") : undefined}
        >
          {topRow}
          {/* The creation row's `Create`: a refusal comes back to the row. */}
          <button
            type="button"
            onClick={() => {
              void Promise.resolve(onCreateChannel?.("gamma")).catch(() => undefined);
            }}
          >
            Create collection gamma
          </button>
          {showEverything && <Link to="/" onClick={onNavClick}>Everything {totalElements}</Link>}
          <button type="button" onClick={onElementClose}>The row of the current place</button>
          {/* The right click on an element's preview in the sidebar. */}
          {["alpha-element", "beta-element"].map((slug, index) => (
            <button key={slug} type="button" onClick={() => onOpenElementMenu?.(element(index + 1, slug), { x: 10, y: 10 })}>
              {`Preview menu of ${slug}`}
            </button>
          ))}
          {orderedTags
            .filter((tag) => !normalizedSearchQuery || tag.tag.toLowerCase().includes(normalizedSearchQuery))
            .map((tag) => (
              <MockCollectionRow key={tag.tag} tag={tag.tag}>
                <Link to={`/channel/${encodeURIComponent(tag.tag)}`} onClick={onNavClick} data-sidebar-row-body="">
                  {tag.tag}
                </Link>
                {/* The row's Connect or Disconnect while an element is open. */}
                {linkedElementSlug !== null && (
                  <button
                    type="button"
                    data-sidebar-link-action=""
                    onClick={() => onToggleLinkedTag?.(linkedElementSlug, tag.tag, linkedTags.includes(tag.tag))}
                  >
                    {`${linkedTags.includes(tag.tag) ? "Disconnect" : "Connect"} ${tag.tag}`}
                  </button>
                )}
                {sidebarMockState.thumbnails
                  .filter((thumbnail) => thumbnail.tag === tag.tag)
                  .map((thumbnail) => (
                    <MockThumbnail
                      key={thumbnail.slug}
                      tag={thumbnail.tag}
                      slug={thumbnail.slug}
                      dragId={thumbnail.dragId}
                      data={thumbnail.data}
                    />
                  ))}
                {/* `Delete collection?`'s `Delete`: the window closed on it. */}
                <button type="button" onClick={() => void onDeleteTag?.(tag.tag)}>
                  {`Delete collection ${tag.tag}`}
                </button>
              </MockCollectionRow>
            ))}
        </nav>
      );
    },
  };
});

function element(id: number, slug: string): LightElement {
  return lightElement({
    id,
    slug,
    element_kind: "article",
    title: slug,
    url: null,
    media_file: null,
    thumbnail: null,
    saved_at: "2026-04-17T00:00:00Z",
    width: null,
    height: null,
    author: null,
    body: `${slug} body`,
    first_image: null,
    media_urls: null,
    media_dimensions: null,
    preview_manifest: null,
    collections: [],
    feed_playback: null,
  });
}

function indexedElement(id: number, slug: string, title = slug): IndexedElement {
  return completeIndexedElement({
    ...element(id, slug),
    title,
    description: null,
    source: null,
    thumb_format: null,
    thumb_mtime: 0,
    related_notes: [],
    body_hash: null,
    tags: [],
  });
}

function vaultOpenResult(overrides: Partial<VaultOpenResult> = {}): VaultOpenResult {
  return {
    vault_id: "space",
    indexed: 2,
    errors: 0,
    sync_in_progress: false,
    derived_store_ready: true,
    thumbs_root: "/derived/thumbs",
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Bottom-bar entries put the keystroke and the label in separate nodes, so a
// text query does not resolve them; the entry is matched on its full text.
function bottomBarEntry(label: string): HTMLElement | null {
  const bar = document.querySelector("[data-bottom-action-bar]");
  if (!bar) return null;
  return Array.from(bar.querySelectorAll<HTMLElement>("button"))
    .find((entry) => entry.textContent?.includes(label)) ?? null;
}

/** The place's name in the top row's path (TopCollectionSwitcher): its box,
 *  once it names `name`. */
function topPlace(name: string): HTMLElement {
  const place = document.querySelector<HTMLElement>("[data-top-collection-switcher]");
  const shown = place?.querySelector("[data-top-collection-name]")?.textContent;
  if (!place || shown !== name) throw new Error(`The top row names ${shown ?? "nothing"}, not ${name}`);
  return place;
}

describe("AppWithVault", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // A tab's notices live in its page; each test is a page of its own.
    clearActionFailures();
    commandMocks.gridPlaces.length = 0;
    gridScroll.atEnd = false;
    sidebarMockState.thumbnails = [];
    commandMocks.shownFeed = { elements: [], generation: 1 };
    // The journal of the page's own commands is the page's: each test is a
    // page of its own.
    takeOwnFeedChanges();
    commandMocks.readFeedChanges.mockImplementation(async (
      path: string,
      _place: TabLocation,
      _order: string,
      elements: number[],
      end: number | null,
    ) => feedPatchOf(commandMocks.shownFeed.elements, elements, end, {
      path,
      generation: commandMocks.shownFeed.generation,
    }));
    vi.mocked(isTauri).mockReturnValue(false);
    commandMocks.getTabBootstrap.mockResolvedValue(null);
    setTabVisible(true);
    localStorage.clear();
    sidebarResizeState.width = 300;
    sidebarResizeState.collapsed = false;
    sidebarResizeState.isResizing = false;
    sidebarResizeState.widthAnimating = false;
    sidebarResizeState.windowSidebar = undefined;
    clipboardWriteText.mockResolvedValue(undefined);
    webClipboardWriteText.mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: webClipboardWriteText },
    });

    const allElements = [element(1, "alpha-element"), element(2, "beta-element")];
    const alphaElements = [allElements[0]!];
    const betaElements = [allElements[1]!];

    const snapshots = new Map<string, GridSnapshot>([
      ["__all__", gridSnapshot(allElements, 2)],
      ["alpha", gridSnapshot(alphaElements, 2)],
      ["beta", gridSnapshot(betaElements, 2)],
    ]);

    commandMocks.openVault.mockResolvedValue(vaultOpenResult());
    commandMocks.getVaultPath.mockResolvedValue(null);
    commandMocks.startVaultSync.mockResolvedValue(true);
    commandMocks.recordStartupMilestone.mockResolvedValue(undefined);
    commandMocks.startStartupMaintenance.mockResolvedValue(true);
    commandMocks.sweepVaultThumbnails.mockResolvedValue(0);
    commandMocks.createChannel.mockImplementation(async (tag: string) => ({
      tag,
      description: null,
      color: null,
      icon: null,
      position: 2,
      created_at: "2026-04-17T00:00:00Z",
      element_count: 0,
    }));
    commandMocks.renameElementFile.mockReset();
    commandMocks.checkElementRename.mockResolvedValue(null);
    commandMocks.prepareDeleteElement.mockResolvedValue({
      slug: "alpha-element",
      markdown_file: "alpha-element.md",
      unused_media: [],
      shared_media: [],
    });
    commandMocks.deleteElement.mockResolvedValue({ removed: true, kept_media: [] });
    commandMocks.deleteElements.mockResolvedValue({ removed: 2, kept_media: [] });
    commandMocks.deleteChannel.mockResolvedValue({ deleted: true, kept_links: [] });
    commandMocks.mergeElements.mockResolvedValue({ timing: { elements: 2, pictures: 0, steps: [] } });
    commandMocks.getElement.mockImplementation(async (slug: string) => indexedElement(1, slug, slug));
    commandMocks.listGridElements.mockImplementation(async (tag, offset, limit, query) => {
      if (isSearchOverlayQuery(limit, query)) {
        return snapshots.get(tag ?? "__all__") ?? snapshots.get("__all__")!;
      }
      expect(offset).toBe(0);
      expect(limit).toBe(200);
      // The feed reads in its default order; it never sends a search text.
      expect(query).toBe("newest");
      return snapshots.get(tag ?? "__all__") ?? snapshots.get("__all__")!;
    });
    commandMocks.listTaxonomySnapshot.mockResolvedValue({
      generation: 1,
      tags: [
        { tag: "alpha", count: 1 },
        { tag: "beta", count: 1 },
      ],
      channels: [
        {
          tag: "alpha",
          description: null,
          color: null,
          icon: null,
          position: 0,
          created_at: "2026-04-17T00:00:00Z",
          element_count: 1,
        },
        {
          tag: "beta",
          description: null,
          color: null,
          icon: null,
          position: 1,
          created_at: "2026-04-17T00:00:00Z",
          element_count: 1,
        },
      ],
      total_elements: 2,
      memberships: [],
    });
  });

  it("keeps only the latest vault mounted during rapid A to B switching", async () => {
    const firstA = deferred<VaultOpenResult>();
    const firstB = deferred<VaultOpenResult>();
    const secondA = deferred<VaultOpenResult>();
    const secondB = deferred<VaultOpenResult>();
    const pendingOpens = [firstA, firstB, secondA, secondB];
    commandMocks.getVaultPath.mockResolvedValue("/spaces/A");
    commandMocks.openVault.mockImplementation(async () => {
      const pending = pendingOpens.shift();
      if (!pending) throw new Error("unexpected openVault call");
      return pending.promise;
    });
    const latest = element(90, "latest-space-b");
    commandMocks.listGridElements.mockResolvedValue(gridSnapshot([latest]));
    commandMocks.listTaxonomySnapshot.mockResolvedValue({
      generation: 1,
      tags: [],
      channels: [],
      total_elements: 1,
      memberships: [],
    });

    render(<App />);
    await waitFor(() => {
      expect(commandMocks.openVault).toHaveBeenNthCalledWith(1, "/spaces/A");
    });

    fireEvent(
      window,
      new CustomEvent("vault-selected", {
        detail: { payload: { path: "/spaces/B" } },
      }),
    );
    await waitFor(() => {
      expect(commandMocks.openVault).toHaveBeenNthCalledWith(2, "/spaces/B");
    });
    fireEvent(
      window,
      new CustomEvent("vault-selected", {
        detail: { payload: { path: "/spaces/A" } },
      }),
    );
    await waitFor(() => {
      expect(commandMocks.openVault).toHaveBeenNthCalledWith(3, "/spaces/A");
    });
    fireEvent(
      window,
      new CustomEvent("vault-selected", {
        detail: { payload: { path: "/spaces/B" } },
      }),
    );
    await waitFor(() => {
      expect(commandMocks.openVault).toHaveBeenNthCalledWith(4, "/spaces/B");
    });

    await act(async () => {
      secondB.resolve(vaultOpenResult({ indexed: 1 }));
      await secondB.promise;
    });
    await waitFor(() => {
      expect(screen.getByTestId("grid-title-latest-space-b")).toHaveTextContent(
        "latest-space-b",
      );
    });

    await act(async () => {
      firstA.resolve(vaultOpenResult());
      firstB.resolve(vaultOpenResult());
      secondA.resolve(vaultOpenResult());
      await Promise.all([firstA.promise, firstB.promise, secondA.promise]);
    });

    expect(screen.getByTestId("grid-title-latest-space-b")).toBeInTheDocument();
    expect(commandMocks.listGridElements).toHaveBeenCalledTimes(1);
    expect(commandMocks.listTaxonomySnapshot).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("grid")).toHaveTextContent("__all__:1");
  });

  it("shows a lost space as unavailable only while it is the open one (В2.1)", async () => {
    commandMocks.getVaultPath.mockResolvedValue("/spaces/A");
    commandMocks.listGridElements.mockResolvedValue(gridSnapshot([element(90, "space-element")]));
    commandMocks.listTaxonomySnapshot.mockResolvedValue({
      generation: 1,
      tags: [],
      channels: [],
      total_elements: 1,
      memberships: [],
    });

    render(<App />);
    await waitFor(() => expect(commandMocks.openVault).toHaveBeenCalledWith("/spaces/A"));
    fireEvent(window, new CustomEvent("vault-selected", {
      detail: { payload: { path: "/spaces/B" } },
    }));
    await waitFor(() => expect(commandMocks.openVault).toHaveBeenCalledWith("/spaces/B"));
    await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:1"));

    // A's folder watch reports its loss after the switch to B.
    fireEvent(window, new CustomEvent("space-unavailable", {
      detail: { payload: { path: "/spaces/A", reason: "missing" } },
    }));
    expect(document.querySelector("[data-space-unavailable]")).toBeNull();
    expect(screen.getByTestId("grid")).toHaveTextContent("__all__:1");
    expect(commandMocks.openVault).toHaveBeenLastCalledWith("/spaces/B");

    fireEvent(window, new CustomEvent("space-unavailable", {
      detail: { payload: { path: "/spaces/B", reason: "missing" } },
    }));
    await waitFor(() => expect(document.querySelector("[data-space-unavailable]")).not.toBeNull());
    expect(document.querySelector("[data-space-unavailable-path]")).toHaveTextContent("/spaces/B");
  });

  it("reserves the app minimum from max sidebar plus right pane minimum", async () => {
    const { container } = render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    expect(container.firstElementChild).toHaveStyle({
      minWidth: `${APP_MIN_WIDTH_PX}px`,
    });
    expect(screen.getByRole("main")).toHaveStyle({
      minWidth: `${APP_MAIN_MIN_WIDTH_PX}px`,
    });
  });

  it("paints the first grid page before warming one background page", async () => {
    const first = element(10, "first-page");
    const second = element(11, "warm-page");
    const warmPage = deferred<GridSnapshot>();
    commandMocks.listGridElements.mockImplementation(async (tag, offset, limit, query) => {
      if (isSearchOverlayQuery(limit, query)) {
        return gridSnapshot([]);
      }
      expect(tag).toBeUndefined();
      expect(limit).toBe(200);
      if (offset === 0) {
        return gridSnapshot([first], 2, true);
      }
      expect(offset).toBe(1);
      return warmPage.promise;
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:1");
    });
    await waitFor(() => {
      expect(commandMocks.listGridElements).toHaveBeenCalledWith(undefined, 1, 200, "newest");
    });

    warmPage.resolve(gridSnapshot([second], 2));
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
  });

  // SPEC_STORAGE.md, «Страница ленты по ключу»: a page is read after a
  // place in the feed's order, so a page newer than the list is taken as it
  // is. Until 16.11.2026 pages were read by an element's number, and a page of
  // another generation made the page read the whole feed again from its
  // first element.
  it("takes a page newer than the list without reading the feed again", async () => {
    const first = element(20, "generation-one");
    const second = element(21, "generation-two");
    const newerPage = deferred<GridSnapshot>();
    let firstPageReads = 0;
    commandMocks.listGridElements.mockImplementation(async (tag, offset, limit, query) => {
      if (isSearchOverlayQuery(limit, query)) return gridSnapshot([]);
      expect(tag).toBeUndefined();
      expect(limit).toBe(200);
      if (offset === 1) return newerPage.promise;
      expect(offset).toBe(0);
      firstPageReads += 1;
      return gridSnapshot([first], 2, true, 1);
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(commandMocks.listGridElements).toHaveBeenCalledWith(undefined, 1, 200, "newest");
    });

    newerPage.resolve(gridSnapshot([second], 2, false, 2));

    await waitFor(() => {
      expect(screen.getByTestId("grid-slugs")).toHaveTextContent(/^generation-one,generation-two$/);
    });
    expect(firstPageReads).toBe(1);
  });

  // A page read before a change the list already shows may hold elements as
  // they were: it is dropped and asked again, not put after the list.
  it("asks again for a page older than the list", async () => {
    const first = element(20, "generation-one");
    const kept = element(22, "kept-element");
    const second = element(21, "generation-two");
    const olderPage = deferred<GridSnapshot>();
    let pageReads = 0;
    commandMocks.listGridElements.mockImplementation(async (_tag, offset, limit, query) => {
      if (isSearchOverlayQuery(limit, query)) return gridSnapshot([]);
      if (offset === 0) return gridSnapshot([first, kept], 3, true, 5);
      pageReads += 1;
      return pageReads === 1 ? olderPage.promise : gridSnapshot([second], 3, false, 7);
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(pageReads).toBe(1));

    // A ready preview is read into the list while the page is out: the list
    // is now at a newer generation than the page was read at.
    commandMocks.readFeedChanges.mockResolvedValue(feedPatchOf(
      [{ ...first, preview_manifest: "ready" }, kept, second], [20], 22,
      { path: "/vault", generation: 7 },
    ));
    fireEvent(window, new CustomEvent("thumb:updated", {
      detail: { payload: { slug: "generation-one", is_text: false } },
    }));
    await waitFor(() => expect(screen.getByTestId("grid-previews")).toHaveTextContent("generation-one:ready"));

    olderPage.resolve(gridSnapshot([second], 3, false, 6));

    await waitFor(() => expect(pageReads).toBe(2));
    await waitFor(() => {
      expect(screen.getByTestId("grid-slugs")).toHaveTextContent(/^generation-one,kept-element,generation-two$/);
    });
  });

  // SPEC_ELEMENT_ASSOCIATIONS.md, «Лента автора».
  it("opens an author's feed from the open element and leaves it through the sidebar", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
    await screen.findByRole("dialog", { name: "alpha-element.md" });

    fireEvent.click(screen.getByRole("button", { name: "Open author feed" }));

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("author @kotecinho:");
    });
    // The element closes on the way; the feed reads that author's elements.
    expect(screen.queryByRole("dialog", { name: "alpha-element.md" })).toBeNull();
    expect(commandMocks.gridPlaces).toContainEqual({ kind: "author", author: "@kotecinho" });
    // The path names the author, the sidebar marks no row, no graph.
    // In plain text: an author's feed is no collection to rename (31.10.2026).
    expect(topPlace("@kotecinho").querySelector("[data-top-place-plain]")).not.toBeNull();
    expect(screen.getByRole("link", { name: /Everything 2/ })).not.toHaveAttribute("aria-current", "page");
    expect(document.querySelector("[data-main-view-mode-switcher] [role='tablist']")).toBeNull();

    fireEvent.click(screen.getByRole("link", { name: /Everything 2/ }));
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
  });

  it("does not restart vault sync or taxonomy fetch on route change", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(commandMocks.openVault).toHaveBeenCalledWith("/vault");
    });
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    await waitFor(() => {
      expect(commandMocks.startVaultSync).toHaveBeenCalledTimes(1);
    });
    expect(commandMocks.listTaxonomySnapshot).toHaveBeenCalledTimes(1);
    expect(commandMocks.listGridElements).toHaveBeenNthCalledWith(1, undefined, 0, 200, "newest");

    fireEvent.click(screen.getByRole("link", { name: "alpha" }));

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1");
    });
    await waitFor(() => {
      expect(topPlace("alpha")).toBeInTheDocument();
    });
    expect(commandMocks.startVaultSync).toHaveBeenCalledTimes(1);
    expect(commandMocks.listTaxonomySnapshot).toHaveBeenCalledTimes(1);
    expect(commandMocks.listGridElements).toHaveBeenNthCalledWith(2, "alpha", 0, 200, "newest");

    fireEvent.click(screen.getByRole("link", { name: "beta" }));

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("beta:1");
    });
    expect(commandMocks.startVaultSync).toHaveBeenCalledTimes(1);
    expect(commandMocks.listTaxonomySnapshot).toHaveBeenCalledTimes(1);
    expect(commandMocks.listGridElements).toHaveBeenNthCalledWith(3, "beta", 0, 200, "newest");

    fireEvent.click(screen.getByRole("link", { name: /Everything 2/ }));

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    await waitFor(() => {
      expect(topPlace("Everything")).toBeInTheDocument();
    });
    expect(commandMocks.startVaultSync).toHaveBeenCalledTimes(1);
    expect(commandMocks.listTaxonomySnapshot).toHaveBeenCalledTimes(1);
    expect(commandMocks.listGridElements).toHaveBeenNthCalledWith(4, undefined, 0, 200, "newest");
  });

  it("starts process maintenance only after the first route is committed", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    await waitFor(() => {
      expect(commandMocks.startStartupMaintenance).toHaveBeenCalledTimes(1);
    });
    expect(commandMocks.recordStartupMilestone).toHaveBeenCalledWith("first_route_committed");
    // The mocked grid paints no elements: the milestone waits for the real
    // grid's report (SPEC_AUDIT_FIXES.md, А8.2).
    expect(commandMocks.recordStartupMilestone).not.toHaveBeenCalledWith("first_elements_painted");
    reportElementsRendered();
    await waitFor(() => {
      expect(commandMocks.recordStartupMilestone).toHaveBeenCalledWith("first_elements_painted");
    });
    expect(commandMocks.recordStartupMilestone).toHaveBeenCalledWith("interactive");
    expect(commandMocks.recordStartupMilestone).toHaveBeenCalledWith("update_ready");
  });

  it("never accepts a failed space load as a healthy updated app", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    commandMocks.openVault.mockRejectedValue(new Error("database schema is newer than supported"));
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await screen.findByText("database schema is newer than supported");
    await waitFor(() => expect(commandMocks.recordStartupMilestone).toHaveBeenCalledWith("interactive"));
    expect(commandMocks.recordStartupMilestone).not.toHaveBeenCalledWith("update_ready");
  });

  it("never accepts a failed initial selection read as a healthy updated app", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    commandMocks.getVaultPath.mockRejectedValue(new Error("selection unreadable"));
    render(<MemoryRouter><App /></MemoryRouter>);
    await waitFor(() => expect(commandMocks.recordStartupMilestone).toHaveBeenCalledWith("interactive"));
    expect(commandMocks.recordStartupMilestone).not.toHaveBeenCalledWith("update_ready");
  });

  it("accepts a healthy app with no configured space", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    commandMocks.getVaultPath.mockResolvedValue(null);
    render(<MemoryRouter><App /></MemoryRouter>);
    await waitFor(() => expect(commandMocks.recordStartupMilestone).toHaveBeenCalledWith("update_ready"));
  });

  it("keeps the first route usable while startup maintenance is still pending", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    commandMocks.startStartupMaintenance.mockReturnValue(new Promise(() => {}));

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    await waitFor(() => {
      expect(commandMocks.startStartupMaintenance).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    expect(commandMocks.recordStartupMilestone).toHaveBeenCalledWith("interactive");
  });

  it("catches up with the disk when the backend asks, not while startup sync runs (В42)", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(commandMocks.startVaultSync).toHaveBeenCalledTimes(1);
    });
    fireEvent(window, new CustomEvent("tab-refresh-requested", { detail: { payload: null } }));
    expect(commandMocks.sweepVaultThumbnails).not.toHaveBeenCalled();

    fireEvent(
      window,
      new CustomEvent("vault-sync-finished", {
        detail: {
          payload: {
            path: "/vault",
            indexed: 0,
            errors: 0,
            error: null,
          },
        },
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid-route-ready")).toHaveTextContent("true");
    });
    // Focus and a shown page no longer start it: switching tabs would (В42).
    fireEvent.focus(window);
    fireEvent(document, new Event("visibilitychange"));
    expect(commandMocks.sweepVaultThumbnails).not.toHaveBeenCalled();

    const listCallsBefore = commandMocks.listGridElements.mock.calls.length;
    fireEvent(window, new CustomEvent("tab-refresh-requested", { detail: { payload: null } }));
    await waitFor(() => {
      expect(commandMocks.sweepVaultThumbnails).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(commandMocks.listGridElements.mock.calls.length).toBeGreaterThan(listCallsBefore);
    });
  });

  it("does not treat a pending uncached route as an authoritative empty grid", async () => {
    const alphaDeferred = deferred<GridSnapshot>();
    commandMocks.listGridElements.mockImplementation(async (tag, offset, limit, query) => {
      if (isSearchOverlayQuery(limit, query)) {
        return gridSnapshot([]);
      }
      expect(offset).toBe(0);
      expect(limit).toBe(200);
      // The feed reads in its default order; it never sends a search text.
      expect(query).toBe("newest");
      if ((tag ?? "__all__") === "__all__") {
        return gridSnapshot([]);
      }
      if (tag === "alpha") {
        return alphaDeferred.promise;
      }
      return gridSnapshot([]);
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:0");
      expect(screen.getByTestId("grid-route-ready")).toHaveTextContent("true");
    });

    fireEvent.click(await screen.findByRole("link", { name: "alpha" }));

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("alpha:0");
    });
    expect(screen.getByTestId("grid-route-ready")).toHaveTextContent("false");

    alphaDeferred.resolve(gridSnapshot([element(1, "alpha-element")]));

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1");
    });
    expect(screen.getByTestId("grid-route-ready")).toHaveTextContent("true");
  });

  it("loads the current route when navigation happens before the initial grid resolves", async () => {
    const allSnapshot: GridSnapshot = {
      generation: 1,
      elements: [element(1, "alpha-element"), element(2, "beta-element")],
      total_elements: 2,
      has_more: false,
    };
    const alphaSnapshot: GridSnapshot = {
      generation: 1,
      elements: [element(1, "alpha-element")],
      total_elements: 1,
      has_more: false,
    };
    const allDeferred = deferred<GridSnapshot>();

    commandMocks.listGridElements.mockImplementation(async (tag, offset, limit, query) => {
      if (isSearchOverlayQuery(limit, query)) {
        return gridSnapshot([]);
      }
      expect(offset).toBe(0);
      expect(limit).toBe(200);
      if ((tag ?? "__all__") === "__all__") {
        return allDeferred.promise;
      }
      if (tag === "alpha") {
        return alphaSnapshot;
      }
      return allSnapshot;
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("link", { name: "alpha" }));
    allDeferred.resolve(allSnapshot);

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1");
    });
    expect(commandMocks.listGridElements).toHaveBeenNthCalledWith(1, undefined, 0, 200, "newest");
    expect(commandMocks.listGridElements).toHaveBeenLastCalledWith("alpha", 0, 200, "newest");
  });

  it("closes Detail and switches channel with the keyboard shortcut", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
    await waitFor(() => {
      expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element");
    });

    // The open element belongs to the channel being left, so it goes with it.
    // Detail is a full-screen viewer inside the same route, not a modal that
    // owns the keyboard.
    fireEvent.keyDown(window, { key: "ArrowDown", metaKey: true, altKey: true });

    await waitFor(() => {
      expect(commandMocks.listGridElements).toHaveBeenLastCalledWith("alpha", 0, 200, "newest");
    });
    await waitFor(() => {
      expect(screen.queryByTestId("detail-title")).not.toBeInTheDocument();
    });
  });

  describe("the keyboard's focus in the sidebar (SPEC_KEYBOARD.md, «Sidebar»)", () => {
    beforeEach(() => {
      feedKeyboardFocus.take.mockReset().mockReturnValue(true);
      feedKeyboardFocus.release.mockReset();
    });

    const tree = (path: string) => (
      <MemoryRouter initialEntries={[path]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>
    );
    async function renderAt(path: string, grid: string) {
      const view = render(tree(path));
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent(grid));
      return view;
    }
    const entries = () => Array.from(document.querySelectorAll<HTMLElement>("[data-bar-entry]"))
      .map((node) => node.dataset.barEntry!);
    const SIDEBAR_ENTRIES = ["sidebar-navigate", "sidebar-open", "sidebar-menu", "sidebar-go", "sidebar-unfocus"];
    const focusedRowKey = () => document.querySelector("[data-sidebar-mock]")
      ?.getAttribute("data-sidebar-mock-keyboard-row") ?? null;
    const reachEdge = () => fireEvent.click(screen.getByRole("button", { name: "Reach the feed's left edge" }));
    const bar = (name: string) => within(document.querySelector("[data-bottom-action-bar]") as HTMLElement)
      .getByRole("button", { name });

    it("shows the sidebar's commands, in order, in place of the element's", async () => {
      await renderAt("/channel/alpha", "alpha:1");
      expect(entries()).toContain("navigate");
      expect(entries().filter((id) => SIDEBAR_ENTRIES.includes(id))).toEqual([]);

      reachEdge();
      expect(focusedRowKey()).toBe("tag:alpha");
      expect(screen.getByTestId("grid-keyboard-disabled")).toHaveTextContent("true");
      expect(entries().filter((id) => SIDEBAR_ENTRIES.includes(id))).toEqual(SIDEBAR_ENTRIES);
      expect(entries()).not.toContain("navigate");
      expect(bar("↑↓ Navigate")).toBeInTheDocument();
      expect(bar("↵ Open")).toBeInTheDocument();
      expect(bar("⌘K Open menu")).toBeInTheDocument();
      expect(bar("→ Back")).toBeInTheDocument();
      expect(bar("esc Unfocus")).toBeInTheDocument();
      fireEvent.keyDown(window, { key: "ArrowUp" });
      expect(focusedRowKey()).toBe("all");
      expect(bar("→ Back")).toBeInTheDocument();
    });

    it("offers no menu on Everything's row, which has none", async () => {
      await renderAt("/", "__all__:2");
      reachEdge();
      expect(focusedRowKey()).toBe("all");
      expect(entries()).toContain("sidebar-open");
      expect(entries()).not.toContain("sidebar-menu");
    });

    describe("an author's feed, which has no row of its own (М1)", () => {
      const onAuthor = () => renderAt("/author/%40kotecinho", "author @kotecinho");

      it("← lands on the top visible row, with the sidebar's commands in the bar", async () => {
        await onAuthor();
        reachEdge();
        expect(focusedRowKey()).toBe("all");
        expect(entries().filter((id) => SIDEBAR_ENTRIES.includes(id))).toEqual(
          SIDEBAR_ENTRIES.filter((id) => id !== "sidebar-menu"),
        );
        expect(bar("↵ Open")).toBeInTheDocument();
        expect(bar("→ Back")).toBeInTheDocument();
        expect(feedKeyboardFocus.take).not.toHaveBeenCalled();
      });

      it("→ from another row returns to the same feed: it opens nothing and changes no route", async () => {
        await onAuthor();
        reachEdge();
        fireEvent.keyDown(window, { key: "ArrowDown" });
        expect(focusedRowKey()).toBe("tag:alpha");
        const route = commandMocks.listGridElements.mock.calls.length;
        fireEvent.keyDown(window, { key: "ArrowRight" });
        expect(focusedRowKey()).toBeNull();
        expect(feedKeyboardFocus.take).toHaveBeenCalledTimes(1);
        await act(async () => undefined);
        expect(screen.getByTestId("grid")).toHaveTextContent("author @kotecinho");
        expect(commandMocks.listGridElements.mock.calls.length).toBe(route);
      });

      it("Enter on a row opens that collection, and the focus stays on it", async () => {
        await onAuthor();
        reachEdge();
        fireEvent.keyDown(window, { key: "ArrowDown" });
        fireEvent.keyDown(window, { key: "Enter" });
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1"));
        expect(focusedRowKey()).toBe("tag:alpha");
        expect(feedKeyboardFocus.take).not.toHaveBeenCalled();
      });

      it("Escape leaves with nothing focused, and a hidden sidebar goes", async () => {
        sidebarResizeState.collapsed = true;
        await onAuthor();
        reachEdge();
        expect(focusedRowKey()).toBe("all");
        expect(bar("⌃⌘S Hide Sidebar")).toBeInTheDocument();
        fireEvent.keyDown(window, { key: "Escape" });
        expect(focusedRowKey()).toBeNull();
        expect(feedKeyboardFocus.release).toHaveBeenCalledTimes(1);
        expect(bar("⌃⌘S Show Sidebar")).toBeInTheDocument();
      });

      it("with no row matching a query, ← lands in the field, and Escape comes to the top of the whole list", async () => {
        await onAuthor();
        const field = screen.getByRole("textbox", { name: "Find or create collection" }) as HTMLInputElement;
        act(() => field.focus());
        fireEvent.change(field, { target: { value: "zzz" } });
        act(() => field.blur());
        reachEdge();
        expect(field).toHaveFocus();
        expect(field.selectionStart).toBe(3);
        fireEvent.keyDown(field, { key: "Escape" });
        expect(field).toHaveValue("");
        expect(focusedRowKey()).toBe("all");
      });

      describe("with an element open over it, the element's rules hold", () => {
        async function elementOverAuthor() {
          await onAuthor();
          const elements = await screen.findAllByRole("button", { name: /^Open (alpha|beta)-element$/ });
          fireEvent.click(elements[0] as HTMLElement);
          await waitFor(() => expect(screen.queryByTestId("detail-title")).not.toBeNull());
          fireEvent.keyDown(window, { key: "ArrowLeft" });
          expect(focusedRowKey()).toBe("all");
        }

        it("→ from any row returns to the element, which stays, and the route too", async () => {
          await elementOverAuthor();
          fireEvent.keyDown(window, { key: "ArrowDown" });
          expect(bar("→ Back")).toBeInTheDocument();
          fireEvent.keyDown(window, { key: "ArrowRight" });
          expect(focusedRowKey()).toBeNull();
          expect(screen.queryByTestId("detail-title")).not.toBeNull();
          expect(screen.getByTestId("grid")).toHaveTextContent("author @kotecinho");
          expect(feedKeyboardFocus.take).not.toHaveBeenCalled();
        });

        it("Enter toggles the connection on a collection's row, and opens nothing", async () => {
          commandMocks.addTag.mockClear();
          await elementOverAuthor();
          fireEvent.keyDown(window, { key: "ArrowDown" });
          expect(bar("↵ Connect")).toBeInTheDocument();
          fireEvent.keyDown(window, { key: "Enter" });
          await waitFor(() => expect(commandMocks.addTag).toHaveBeenCalledWith(expect.any(String), "alpha"));
          expect(focusedRowKey()).toBe("tag:alpha");
          expect(screen.queryByTestId("detail-title")).not.toBeNull();
          expect(screen.getByTestId("grid")).toHaveTextContent("author @kotecinho");
        });
      });
    });

    describe("a hidden sidebar (М8)", () => {
      beforeEach(() => {
        sidebarResizeState.collapsed = true;
        sidebarResizeState.toggleCollapsed.mockClear();
      });

      it("opens for the keyboard, without the toggle that stores it", async () => {
        await renderAt("/", "__all__:2");
        expect(bar("⌃⌘S Show Sidebar")).toBeInTheDocument();
        reachEdge();
        expect(focusedRowKey()).toBe("all");
        expect(bar("⌃⌘S Hide Sidebar")).toBeInTheDocument();
        expect(sidebarResizeState.toggleCollapsed).not.toHaveBeenCalled();
        expect(commandMocks.setWindowSidebar).not.toHaveBeenCalled();
      });

      it("hides on → Back and on esc Unfocus", async () => {
        await renderAt("/", "__all__:2");
        reachEdge();
        fireEvent.click(bar("→ Back"));
        expect(focusedRowKey()).toBeNull();
        expect(feedKeyboardFocus.take).toHaveBeenCalledTimes(1);
        expect(bar("⌃⌘S Show Sidebar")).toBeInTheDocument();

        reachEdge();
        fireEvent.click(bar("esc Unfocus"));
        expect(feedKeyboardFocus.release).toHaveBeenCalledTimes(1);
        expect(bar("⌃⌘S Show Sidebar")).toBeInTheDocument();
        expect(commandMocks.setWindowSidebar).not.toHaveBeenCalled();
      });

      it("→ Back on another row hides it at once, and the route stays", async () => {
        await renderAt("/", "__all__:2");
        reachEdge();
        fireEvent.keyDown(window, { key: "ArrowDown" });
        expect(focusedRowKey()).toBe("tag:alpha");
        const route = commandMocks.listGridElements.mock.calls.length;
        fireEvent.click(bar("→ Back"));
        expect(bar("⌃⌘S Show Sidebar")).toBeInTheDocument();
        expect(focusedRowKey()).toBeNull();
        expect(feedKeyboardFocus.take).toHaveBeenCalledTimes(1);
        await act(async () => undefined);
        expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
        expect(commandMocks.listGridElements.mock.calls.length).toBe(route);
      });

      it("stays through ↵ Open, and the next → is Back", async () => {
        await renderAt("/", "__all__:2");
        reachEdge();
        fireEvent.keyDown(window, { key: "ArrowDown" });
        fireEvent.click(bar("↵ Open"));
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha"));
        expect(focusedRowKey()).toBe("tag:alpha");
        expect(bar("⌃⌘S Hide Sidebar")).toBeInTheDocument();
        expect(bar("→ Back")).toBeInTheDocument();
        expect(feedKeyboardFocus.take).not.toHaveBeenCalled();
      });

      it("⌘⌥↑↓ moves the focus with the route, and it stays", async () => {
        await renderAt("/", "__all__:2");
        reachEdge();
        fireEvent.keyDown(window, { key: "ArrowDown", metaKey: true, altKey: true });
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha"));
        expect(focusedRowKey()).toBe("tag:alpha");
        expect(bar("⌃⌘S Hide Sidebar")).toBeInTheDocument();
      });

      it("the bar's Hide Sidebar hides what is on screen, with nothing to store", async () => {
        await renderAt("/", "__all__:2");
        reachEdge();
        fireEvent.click(bar("⌃⌘S Hide Sidebar"));
        await waitFor(() => expect(focusedRowKey()).toBeNull());
        expect(bar("⌃⌘S Show Sidebar")).toBeInTheDocument();
        expect(sidebarResizeState.toggleCollapsed).not.toHaveBeenCalled();
        expect(feedKeyboardFocus.take).toHaveBeenCalledTimes(1);
      });

      it("after the pointer took over a later route change still hides it", async () => {
        await renderAt("/", "__all__:2");
        reachEdge();
        fireEvent.pointerDown(document.body);
        expect(focusedRowKey()).toBeNull();
        expect(bar("⌃⌘S Hide Sidebar")).toBeInTheDocument();

        fireEvent.click(within(document.querySelector("[data-sidebar-mock]") as HTMLElement).getByRole("link", { name: "alpha" }));
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha"));
        await waitFor(() => expect(bar("⌃⌘S Show Sidebar")).toBeInTheDocument());
        expect(feedKeyboardFocus.take).not.toHaveBeenCalled();
      });

      it("leaves the sidebar over the feed closed in the same way (У4)", async () => {
        const narrowWindow = window.innerWidth;
        window.innerWidth = 500;
        try {
          await renderAt("/", "__all__:2");
          expect(document.querySelector("[data-sidebar-overlay]")).toBeNull();
          reachEdge();
          expect(document.querySelector("[data-sidebar-overlay]")).toHaveAttribute("data-sidebar-overlay");
          expect(focusedRowKey()).toBe("all");
          const panel = document.querySelector("[data-sidebar-overlay-panel]") as HTMLElement;

          // Escape is heard by the panel first, and is the focus's own.
          fireEvent.keyDown(panel, { key: "Escape" });
          expect(focusedRowKey()).toBeNull();
          expect(feedKeyboardFocus.release).toHaveBeenCalledTimes(1);
          expect(feedKeyboardFocus.take).not.toHaveBeenCalled();
          expect(commandMocks.setWindowSidebar).not.toHaveBeenCalled();
        } finally {
          window.innerWidth = narrowWindow;
        }
      });
    });

    describe("from an open element (М9)", () => {
      async function openElement(path = "/", grid = "__all__:2") {
        const view = await renderAt(path, grid);
        fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
        await waitFor(() => expect(screen.getByTestId("detail-title")).toBeInTheDocument());
        return view;
      }
      const hasElement = () => screen.queryByTestId("detail-title") !== null;

      afterEach(() => {
        localStorage.removeItem(ELEMENT_VIEW_STORAGE_KEY);
        reloadElementView();
        delete (HTMLElement.prototype as { animate?: unknown }).animate;
      });

      it("ArrowLeft goes to the row, and the sidebar's commands take the bar from the element's", async () => {
        await openElement();
        expect(entries()).toEqual(expect.arrayContaining(["element-menu", "close-element"]));
        fireEvent.keyDown(window, { key: "ArrowLeft" });
        expect(focusedRowKey()).toBe("all");
        expect(entries()).not.toContain("element-menu");
        expect(entries()).not.toContain("close-element");
        expect(entries()).toEqual(expect.arrayContaining(["sidebar-go", "sidebar-unfocus"]));
      });

      it("works the same in the element's window", async () => {
        Object.defineProperty(HTMLElement.prototype, "animate", {
          configurable: true,
          value: vi.fn(() => ({ onfinish: null, cancel: vi.fn() })),
        });
        setElementView("peek");
        await openElement();
        await waitFor(() => expect(document.querySelector("[data-element-peek]")).not.toBeNull());
        fireEvent.keyDown(window, { key: "ArrowLeft" });
        expect(focusedRowKey()).toBe("all");
        fireEvent.keyDown(window, { key: "ArrowRight" });
        expect(focusedRowKey()).toBeNull();
        expect(hasElement()).toBe(true);
      });

      it("a field in focus keeps ArrowLeft", async () => {
        await openElement();
        const field = document.createElement("input");
        document.body.append(field);
        field.focus();
        fireEvent.keyDown(field, { key: "ArrowLeft" });
        expect(focusedRowKey()).toBeNull();
        field.remove();
      });

      it("→ Back returns to the element, which stays open, and the element's commands come back", async () => {
        await openElement();
        fireEvent.keyDown(window, { key: "ArrowLeft" });
        fireEvent.click(bar("→ Back"));
        expect(focusedRowKey()).toBeNull();
        expect(hasElement()).toBe(true);
        expect(feedKeyboardFocus.take).not.toHaveBeenCalled();
        expect(entries()).toContain("close-element");
      });

      it("no ↵ entry on Everything's row, and Connect or Disconnect by the row's state on a collection's", async () => {
        await openElement();
        fireEvent.keyDown(window, { key: "ArrowLeft" });
        expect(focusedRowKey()).toBe("all");
        expect(entries()).not.toContain("sidebar-open");
        expect(entries()).not.toContain("sidebar-menu");
        expect(bar("→ Back")).toBeInTheDocument();

        fireEvent.keyDown(window, { key: "ArrowDown" });
        expect(focusedRowKey()).toBe("tag:alpha");
        expect(bar("→ Back")).toBeInTheDocument();
        const linked = /↵ (Connect|Disconnect)/;
        expect(within(document.querySelector("[data-bottom-action-bar]") as HTMLElement)
          .getByRole("button", { name: linked })).toBeInTheDocument();
      });

      it("↵ toggles the file's connection twice, the bar and the button following, the focus and the element staying", async () => {
        const tags = new Set<string>();
        commandMocks.addTag.mockClear();
        commandMocks.removeTag.mockClear();
        commandMocks.addTag.mockImplementation(async (_slug, tag) => { tags.add(tag); });
        commandMocks.removeTag.mockImplementation(async (_slug, tag) => { tags.delete(tag); });
        commandMocks.getElement.mockImplementation(async (slug: string) => ({ ...indexedElement(1, slug), tags: [...tags] }));
        await openElement();
        const route = commandMocks.listGridElements.mock.calls.length;
        fireEvent.keyDown(window, { key: "ArrowLeft" });
        fireEvent.keyDown(window, { key: "ArrowDown" });
        expect(focusedRowKey()).toBe("tag:alpha");
        expect(bar("↵ Connect")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Connect alpha" })).toBeInTheDocument();

        fireEvent.keyDown(window, { key: "Enter" });
        await waitFor(() => expect(commandMocks.addTag).toHaveBeenCalledWith("alpha-element", "alpha"));
        await waitFor(() => expect(bar("↵ Disconnect")).toBeInTheDocument());
        expect(screen.getByRole("button", { name: "Disconnect alpha" })).toBeInTheDocument();
        expect(focusedRowKey()).toBe("tag:alpha");

        fireEvent.click(bar("↵ Disconnect"));
        await waitFor(() => expect(commandMocks.removeTag).toHaveBeenCalledWith("alpha-element", "alpha"));
        await waitFor(() => expect(bar("↵ Connect")).toBeInTheDocument());
        expect(focusedRowKey()).toBe("tag:alpha");
        expect(commandMocks.addTag).toHaveBeenCalledTimes(1);
        expect(commandMocks.removeTag).toHaveBeenCalledTimes(1);

        expect(hasElement()).toBe(true);
        expect(screen.getByTestId("grid")).toHaveTextContent("__all__");
        expect(commandMocks.listGridElements.mock.calls.slice(route).every(([tag]) => tag === undefined)).toBe(true);
      });

      it("→ Back after ← on the same row keeps the route and the element", async () => {
        await openElement();
        fireEvent.keyDown(window, { key: "ArrowLeft" });
        expect(bar("→ Back")).toBeInTheDocument();
        fireEvent.keyDown(window, { key: "ArrowRight" });
        expect(focusedRowKey()).toBeNull();
        expect(hasElement()).toBe(true);
        expect(screen.getByTestId("grid")).toHaveTextContent("__all__");
      });

      it("→ Back on another row returns to the element too: no route change, and the element stays", async () => {
        await openElement();
        fireEvent.keyDown(window, { key: "ArrowLeft" });
        fireEvent.keyDown(window, { key: "ArrowDown" });
        expect(focusedRowKey()).toBe("tag:alpha");
        expect(bar("→ Back")).toBeInTheDocument();
        fireEvent.keyDown(window, { key: "ArrowRight" });
        expect(focusedRowKey()).toBeNull();
        expect(hasElement()).toBe(true);
        expect(screen.getByTestId("grid")).toHaveTextContent("__all__");
        expect(feedKeyboardFocus.take).not.toHaveBeenCalled();
      });

      it("a click on a row still opens the collection and closes the element", async () => {
        await openElement();
        fireEvent.click(within(document.querySelector("[data-sidebar-mock]") as HTMLElement).getByRole("link", { name: "alpha" }));
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha"));
        await waitFor(() => expect(hasElement()).toBe(false));
      });

      it("opens a hidden sidebar for the visit and hides it on the way back, storing nothing", async () => {
        sidebarResizeState.collapsed = true;
        await openElement();
        fireEvent.keyDown(window, { key: "ArrowLeft" });
        expect(focusedRowKey()).toBe("all");
        expect(bar("⌃⌘S Hide Sidebar")).toBeInTheDocument();
        fireEvent.keyDown(window, { key: "Escape" });
        expect(focusedRowKey()).toBeNull();
        expect(hasElement()).toBe(true);
        expect(bar("⌃⌘S Show Sidebar")).toBeInTheDocument();
        expect(commandMocks.setWindowSidebar).not.toHaveBeenCalled();
      });

      it("an element opened over the feed's focus by other means returns the focus to the page", async () => {
        await renderAt("/", "__all__:2");
        reachEdge();
        fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
        await waitFor(() => expect(hasElement()).toBe(true));
        await waitFor(() => expect(focusedRowKey()).toBeNull());
        expect(feedKeyboardFocus.take).toHaveBeenCalledTimes(1);
      });
    });

    it("leaves a sidebar the person keeps open as it is", async () => {
      await renderAt("/", "__all__:2");
      reachEdge();
      fireEvent.keyDown(window, { key: "ArrowDown", metaKey: true, altKey: true });
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha"));
      expect(focusedRowKey()).toBe("tag:alpha");
      expect(bar("⌃⌘S Hide Sidebar")).toBeInTheDocument();
      expect(feedKeyboardFocus.take).not.toHaveBeenCalled();
    });

    it("→ Back returns the focus to the page, and stays when the feed has no element", async () => {
      await renderAt("/", "__all__:2");
      reachEdge();
      feedKeyboardFocus.take.mockReturnValueOnce(false);
      fireEvent.click(bar("→ Back"));
      expect(focusedRowKey()).toBe("all");

      fireEvent.click(bar("→ Back"));
      expect(focusedRowKey()).toBeNull();
      expect(feedKeyboardFocus.take).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId("grid-keyboard-disabled")).toHaveTextContent("false");
      expect(entries()).toContain("navigate");
    });

    describe("moving a row (SPEC_KEYBOARD.md, М11; SPEC_COLLECTION_ORDER.md, КП9)", () => {
      const NAMES = ["alpha", "beta", "gamma"];
      /** The vault's order, as the last `move_collection` left it. */
      let vaultOrder: string[];
      const order = () => within(document.querySelector("[data-sidebar-mock]") as HTMLElement)
        .getAllByRole("link")
        .map((link) => link.textContent ?? "")
        .filter((name) => NAMES.includes(name));
      /** The pages in the vault's order: `position` is the place shown. */
      const snapshot = async () => {
        const channels = vaultOrder.map((tag, position) => ({
          tag,
          description: null,
          color: null,
          icon: null,
          position,
          created_at: "2026-04-17T00:00:00Z",
          element_count: 1,
        }));
        return { generation: 1, tags: channels.map(({ tag }) => ({ tag, count: 1 })), channels };
      };
      /** What the backend does with a move: `tag` right under `after`, or first. */
      const written = (tag: string, after: string | null) => {
        const rest = vaultOrder.filter((name) => name !== tag);
        rest.splice(after === null ? 0 : rest.indexOf(after) + 1, 0, tag);
        vaultOrder = rest;
      };
      const move = (key: "ArrowUp" | "ArrowDown", repeat = false) => (
        fireEvent.keyDown(document.body, { key, metaKey: true, shiftKey: true, repeat })
      );
      const settled = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      const notice = () => document.querySelector('[data-action-failure-notice="move-collection"]');
      /** A write the test lets land, or refuses, when it chooses. */
      type HeldWrite = { tag: string; after: string | null; done: () => void };
      const holdWrites = (writes: HeldWrite[]) => {
        let inFlight = 0;
        let mostInFlight = 0;
        commandMocks.moveCollection.mockImplementation((tag, after) => new Promise<undefined>((resolve) => {
          inFlight += 1;
          mostInFlight = Math.max(mostInFlight, inFlight);
          writes.push({
            tag,
            after,
            done: () => {
              inFlight -= 1;
              written(tag, after);
              resolve(undefined);
            },
          });
        }));
        return () => mostInFlight;
      };

      beforeEach(() => {
        vaultOrder = [...NAMES];
        commandMocks.listTaxonomySnapshot.mockImplementation(snapshot as never);
        commandMocks.moveCollection.mockReset();
        commandMocks.moveCollection.mockImplementation(async (tag, after) => {
          written(tag, after);
          return undefined;
        });
      });
      afterEach(() => {
        commandMocks.moveCollection.mockReset();
        commandMocks.moveCollection.mockImplementation(async () => undefined);
      });

      it("⌘⇧↓ and ⌘⇧↑ move the row one place through the command a drag writes, and the focus stays", async () => {
        await renderAt("/channel/alpha", "alpha:1");
        reachEdge();
        expect(order()).toEqual(NAMES);

        expect(move("ArrowDown")).toBe(false);
        expect(order()).toEqual(["beta", "alpha", "gamma"]);
        expect(focusedRowKey()).toBe("tag:alpha");
        // Under the row above its new place.
        expect(commandMocks.moveCollection).toHaveBeenCalledTimes(1);
        expect(commandMocks.moveCollection).toHaveBeenLastCalledWith("alpha", "beta");
        await settled();
        expect(order()).toEqual(["beta", "alpha", "gamma"]);
        expect(focusedRowKey()).toBe("tag:alpha");

        // The first place has no row above it.
        move("ArrowUp");
        expect(order()).toEqual(NAMES);
        expect(commandMocks.moveCollection).toHaveBeenLastCalledWith("alpha", null);
        await settled();
        expect(order()).toEqual(NAMES);
        expect(vaultOrder).toEqual(NAMES);
        expect(focusedRowKey()).toBe("tag:alpha");
        expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1");
        expect(feedKeyboardFocus.take).not.toHaveBeenCalled();
      });

      it("adds no entry to the bottom bar", async () => {
        await renderAt("/channel/alpha", "alpha:1");
        reachEdge();
        expect(entries()).not.toContain("sidebar-move-up");
        expect(entries()).not.toContain("sidebar-move-down");
      });

      it("Everything's row does not move, and nothing moves above it", async () => {
        await renderAt("/", "__all__:2");
        reachEdge();
        expect(focusedRowKey()).toBe("all");
        expect(move("ArrowDown")).toBe(false);
        expect(move("ArrowUp")).toBe(false);
        fireEvent.keyDown(document.body, { key: "ArrowDown" });
        expect(focusedRowKey()).toBe("tag:alpha");
        expect(move("ArrowUp")).toBe(false);
        expect(order()).toEqual(NAMES);
        expect(focusedRowKey()).toBe("tag:alpha");
        expect(commandMocks.moveCollection).not.toHaveBeenCalled();
      });

      it("does nothing at the end of the list, with no wrap", async () => {
        await renderAt("/channel/alpha", "alpha:1");
        reachEdge();
        fireEvent.keyDown(document.body, { key: "ArrowDown" });
        fireEvent.keyDown(document.body, { key: "ArrowDown" });
        expect(focusedRowKey()).toBe("tag:gamma");
        expect(move("ArrowDown")).toBe(false);
        expect(order()).toEqual(NAMES);
        expect(commandMocks.moveCollection).not.toHaveBeenCalled();
      });

      it("does nothing under a query, whose list is ranked, and the key is still taken", async () => {
        await renderAt("/channel/alpha", "alpha:1");
        reachEdge();
        fireEvent.keyDown(document.body, { key: "b" });
        const field = screen.getByRole("textbox", { name: "Find or create collection" });
        fireEvent.change(field, { target: { value: "be" } });
        fireEvent.keyDown(field, { key: "ArrowDown" });
        expect(focusedRowKey()).toBe("tag:beta");
        expect(move("ArrowUp")).toBe(false);
        expect(commandMocks.moveCollection).not.toHaveBeenCalled();
      });

      it("does not start from the filter's field", async () => {
        await renderAt("/channel/alpha", "alpha:1");
        reachEdge();
        fireEvent.keyDown(document.body, { key: "b" });
        const field = screen.getByRole("textbox", { name: "Find or create collection" });
        fireEvent.keyDown(field, { key: "ArrowDown", metaKey: true, shiftKey: true });
        expect(commandMocks.moveCollection).not.toHaveBeenCalled();
      });

      it("a held key writes one at a time, its steps waiting in a row becoming the last", async () => {
        const writes: HeldWrite[] = [];
        const mostInFlight = holdWrites(writes);
        await renderAt("/channel/alpha", "alpha:1");
        reachEdge();
        const reads = commandMocks.listTaxonomySnapshot.mock.calls.length;

        move("ArrowDown");
        move("ArrowDown", true);
        // Both steps show at once; the second waits for the first's write.
        expect(order()).toEqual(["beta", "gamma", "alpha"]);
        expect(writes.map(({ tag, after }) => [tag, after])).toEqual([["alpha", "beta"]]);

        // A step back and on again while it waits: one move goes on, the last.
        move("ArrowUp", true);
        expect(order()).toEqual(["beta", "alpha", "gamma"]);
        move("ArrowDown", true);
        expect(order()).toEqual(["beta", "gamma", "alpha"]);
        expect(writes).toHaveLength(1);

        await act(async () => { writes[0]?.done(); });
        await waitFor(() => expect(writes).toHaveLength(2));
        expect(writes.map(({ tag, after }) => [tag, after])).toEqual([["alpha", "beta"], ["alpha", "gamma"]]);
        // No row snaps back between the writes, and nothing is read until the last.
        expect(order()).toEqual(["beta", "gamma", "alpha"]);
        expect(commandMocks.listTaxonomySnapshot.mock.calls.length).toBe(reads);

        await act(async () => { writes[1]?.done(); });
        await settled();
        expect(writes).toHaveLength(2);
        expect(mostInFlight()).toBe(1);
        expect(commandMocks.listTaxonomySnapshot.mock.calls.length).toBe(reads + 1);
        expect(order()).toEqual(["beta", "gamma", "alpha"]);
        expect(vaultOrder).toEqual(["beta", "gamma", "alpha"]);
        expect(focusedRowKey()).toBe("tag:alpha");
      });

      it("moves of two collections made during a write are both written, in order", async () => {
        const writes: HeldWrite[] = [];
        const mostInFlight = holdWrites(writes);
        await renderAt("/channel/alpha", "alpha:1");
        reachEdge();

        move("ArrowDown");
        expect(order()).toEqual(["beta", "alpha", "gamma"]);
        // To gamma's row, and gamma one place up while alpha's write waits.
        fireEvent.keyDown(document.body, { key: "ArrowDown" });
        expect(focusedRowKey()).toBe("tag:gamma");
        move("ArrowUp");
        expect(order()).toEqual(["beta", "gamma", "alpha"]);
        expect(writes).toHaveLength(1);

        await act(async () => { writes[0]?.done(); });
        await waitFor(() => expect(writes).toHaveLength(2));
        expect(writes.map(({ tag, after }) => [tag, after])).toEqual([["alpha", "beta"], ["gamma", "beta"]]);
        expect(order()).toEqual(["beta", "gamma", "alpha"]);

        await act(async () => { writes[1]?.done(); });
        await settled();
        expect(mostInFlight()).toBe(1);
        expect(vaultOrder).toEqual(["beta", "gamma", "alpha"]);
        expect(order()).toEqual(["beta", "gamma", "alpha"]);
      });

      it("a step made while the list is read back is written too", async () => {
        await renderAt("/channel/alpha", "alpha:1");
        reachEdge();
        let finishRead: (() => void) | undefined;
        commandMocks.listTaxonomySnapshot.mockImplementationOnce((() => new Promise((resolve) => {
          finishRead = () => { void snapshot().then(resolve); };
        })) as never);
        move("ArrowDown");
        await waitFor(() => expect(finishRead).toBeDefined());
        move("ArrowDown", true);
        expect(order()).toEqual(["beta", "gamma", "alpha"]);
        await act(async () => { finishRead?.(); });
        await settled();
        expect(commandMocks.moveCollection).toHaveBeenCalledTimes(2);
        expect(order()).toEqual(["beta", "gamma", "alpha"]);
      });

      it("a refused move tells the tab why and gives the list back to what the vault says", async () => {
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
        commandMocks.moveCollection.mockImplementationOnce(async () => {
          throw new Error("Collection \"beta\" not found.");
        });
        await renderAt("/channel/alpha", "alpha:1");
        reachEdge();
        const reads = commandMocks.listTaxonomySnapshot.mock.calls.length;
        move("ArrowDown");
        await settled();
        expect(order()).toEqual(NAMES);
        expect(commandMocks.listTaxonomySnapshot.mock.calls.length).toBe(reads + 1);
        expect(screen.getByText("Could not move the collection")).toBeInTheDocument();
        expect(notice()).toHaveTextContent("Collection \"beta\" not found.");
        expect(focusedRowKey()).toBe("tag:alpha");

        // The next move that lands takes the notice away.
        move("ArrowDown");
        await settled();
        expect(vaultOrder).toEqual(["beta", "alpha", "gamma"]);
        expect(notice()).toBeNull();
        consoleError.mockRestore();
      });

      it("a refusal after another move landed sends none of those waiting and reads what landed", async () => {
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
        let finishFirst: (() => void) | undefined;
        commandMocks.moveCollection.mockImplementationOnce((tag, after) => new Promise<undefined>((resolve) => {
          finishFirst = () => { written(tag, after); resolve(undefined); };
        }));
        commandMocks.moveCollection.mockImplementationOnce(async () => { throw new Error("no"); });
        await renderAt("/channel/alpha", "alpha:1");
        reachEdge();
        move("ArrowDown");
        // Alpha's step waits behind the first write; gamma's waits behind alpha's.
        move("ArrowDown", true);
        fireEvent.keyDown(document.body, { key: "ArrowUp" });
        expect(focusedRowKey()).toBe("tag:gamma");
        move("ArrowUp");
        await act(async () => { finishFirst?.(); });
        await settled();
        expect(commandMocks.moveCollection).toHaveBeenCalledTimes(2);
        expect(order()).toEqual(["beta", "alpha", "gamma"]);
        expect(notice()).toHaveTextContent("no");
        consoleError.mockRestore();
      });

      it("works over an open element, which stays", async () => {
        await renderAt("/", "__all__:2");
        fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
        await waitFor(() => expect(screen.queryByTestId("detail-title")).not.toBeNull());
        fireEvent.keyDown(window, { key: "ArrowLeft" });
        fireEvent.keyDown(window, { key: "ArrowDown" });
        expect(focusedRowKey()).toBe("tag:alpha");
        move("ArrowDown");
        expect(order()).toEqual(["beta", "alpha", "gamma"]);
        expect(commandMocks.moveCollection).toHaveBeenLastCalledWith("alpha", "beta");
        await settled();
        expect(focusedRowKey()).toBe("tag:alpha");
        expect(screen.queryByTestId("detail-title")).not.toBeNull();
      });

      it("works on the graph, which stays", async () => {
        await renderAt("/channel/alpha", "alpha:1");
        fireEvent.keyDown(window, { key: "Tab" });
        await screen.findByTestId("graph-view");
        fireEvent.keyDown(document.body, { key: "ArrowLeft" });
        expect(focusedRowKey()).toBe("tag:alpha");
        move("ArrowDown");
        expect(order()).toEqual(["beta", "alpha", "gamma"]);
        expect(commandMocks.moveCollection).toHaveBeenLastCalledWith("alpha", "beta");
        await settled();
        expect(focusedRowKey()).toBe("tag:alpha");
        expect(screen.getByTestId("graph-view")).toHaveTextContent("alpha");
      });

      describe("by a drag of the row", () => {
        /// The app's drag threshold, the feed element's.
        const DRAG_DISTANCE_PX = 8;
        /// dnd-kit drops a finished drag's document listeners this long after the release.
        const DND_KIT_LISTENER_RELEASE_MS = 50;
        /// Where the rows stand: jsdom lays nothing out, and a sort is answered
        /// from the rects measured at the start of the gesture.
        const ROW_TOP_PX = 100;
        const ROW_HEIGHT_PX = 30;
        const ROW_WIDTH_PX = 200;
        const rowCenterY = (index: number) => ROW_TOP_PX + index * ROW_HEIGHT_PX + ROW_HEIGHT_PX / 2;

        function layOutRows() {
          for (const [index, name] of NAMES.entries()) {
            const row = document.querySelector<HTMLElement>(`[data-sidebar-row-key="tag:${name}"]`);
            if (row === null) throw new Error(`No row for ${name}`);
            const top = ROW_TOP_PX + index * ROW_HEIGHT_PX;
            row.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: top, width: ROW_WIDTH_PX, height: ROW_HEIGHT_PX });
          }
        }

        function drag(name: string, toIndex: number) {
          const handle = document.querySelector<HTMLElement>(`[data-sidebar-mock-row-handle="${name}"]`);
          if (handle === null) throw new Error(`No handle for ${name}`);
          const fromY = rowCenterY(NAMES.indexOf(name));
          fireEvent.pointerDown(handle, { isPrimary: true, button: 0, clientX: 10, clientY: fromY });
          fireEvent.pointerMove(document, { isPrimary: true, clientX: 10, clientY: fromY + DRAG_DISTANCE_PX + 4 });
          fireEvent.pointerMove(document, { isPrimary: true, clientX: 10, clientY: rowCenterY(toIndex) });
          fireEvent.pointerUp(document, { isPrimary: true, clientX: 10, clientY: rowCenterY(toIndex) });
        }

        afterEach(async () => {
          await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, DND_KIT_LISTENER_RELEASE_MS + 1));
          });
        });

        it("to the first place writes no row above", async () => {
          await renderAt("/channel/alpha", "alpha:1");
          layOutRows();
          drag("gamma", 0);
          expect(order()).toEqual(["gamma", "alpha", "beta"]);
          expect(commandMocks.moveCollection).toHaveBeenCalledTimes(1);
          expect(commandMocks.moveCollection).toHaveBeenLastCalledWith("gamma", null);
          await settled();
          expect(vaultOrder).toEqual(["gamma", "alpha", "beta"]);
          expect(order()).toEqual(["gamma", "alpha", "beta"]);
        });

        it("onto another row writes the row above the new place", async () => {
          await renderAt("/channel/alpha", "alpha:1");
          layOutRows();
          drag("alpha", 1);
          expect(order()).toEqual(["beta", "alpha", "gamma"]);
          expect(commandMocks.moveCollection).toHaveBeenLastCalledWith("alpha", "beta");
          await settled();
          expect(vaultOrder).toEqual(["beta", "alpha", "gamma"]);
        });
      });
    });

    describe("typing in the menu (SPEC_KEYBOARD.md, «Ввод текста в меню»)", () => {
      const field = () => screen.getByRole("textbox", { name: "Find or create collection" }) as HTMLInputElement;
      const rowLink = (name: RegExp) => within(document.querySelector("[data-sidebar-mock]") as HTMLElement)
        .queryByRole("link", { name });
      /** A key where the keyboard stands, as a browser aims it. False when it was taken. */
      const press = (init: KeyboardEventInit) => fireEvent.keyDown(document.activeElement ?? document.body, init);
      const filterTo = (value: string) => fireEvent.change(field(), { target: { value } });
      const grid = () => screen.getByTestId("grid");
      const hasElement = () => screen.queryByTestId("detail-title") !== null;

      async function onRow(path = "/channel/alpha", feed = "alpha:1") {
        await renderAt(path, feed);
        reachEdge();
        expect(focusedRowKey()).toBe(path === "/" ? "all" : "tag:alpha");
      }
      /** On a row of the list `query` leaves, come to by typing on the current one. */
      async function onFilteredRow(query: string, path = "/channel/alpha", feed = "alpha:1") {
        await onRow(path, feed);
        press({ key: query[0] });
        filterTo(query);
        press({ key: "ArrowDown" });
      }
      async function onElementRow() {
        await renderAt("/", "__all__:2");
        fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
        await waitFor(() => expect(hasElement()).toBe(true));
        fireEvent.keyDown(window, { key: "ArrowLeft" });
        expect(focusedRowKey()).toBe("all");
      }

      describe("on a row, with no query", () => {
        it.each([
          ["a letter", { key: "b" }, "b"],
          ["a capital, with ⇧", { key: "B", shiftKey: true }, "B"],
          ["a letter of the Russian layout", { key: "ф", code: "KeyA" }, "ф"],
          ["a digit", { key: "1" }, "1"],
          ["a sign", { key: "-" }, "-"],
        ])("%s takes the focus to the field, and becomes the query", async (_name, init, value) => {
          await onRow();
          expect(press(init)).toBe(false);
          expect(field()).toHaveFocus();
          expect(field()).toHaveValue(value);
          expect(focusedRowKey()).toBeNull();
          expect(entries().filter((id) => SIDEBAR_ENTRIES.includes(id))).toEqual([]);
          expect(feedKeyboardFocus.take).not.toHaveBeenCalled();
          expect(feedKeyboardFocus.release).not.toHaveBeenCalled();
        });

        it.each([
          ["a space", { key: " " }],
          ["Backspace", { key: "Backspace" }],
          ["a dead key", { key: "Dead" }],
          ["⌥ with a character", { key: "å", altKey: true }],
          ["⌘ with a character", { key: "b", metaKey: true }],
          ["⌃ with a character", { key: "b", ctrlKey: true }],
        ])("%s does nothing to the field", async (_name, init) => {
          await onRow();
          press(init);
          expect(field()).not.toHaveFocus();
          expect(field()).toHaveValue("");
          expect(focusedRowKey()).toBe("tag:alpha");
        });

        it("⇧⌘F goes as a character does, with no character", async () => {
          await onRow();
          fireEvent.keyDown(window, { key: "F", code: "KeyF", metaKey: true, shiftKey: true });
          await waitFor(() => expect(field()).toHaveFocus());
          expect(focusedRowKey()).toBeNull();
          press({ key: "Escape" });
          expect(focusedRowKey()).toBe("tag:alpha");
        });

        it("ArrowUp on the top row stays there (М2)", async () => {
          await onRow("/", "__all__:2");
          press({ key: "ArrowUp" });
          expect(focusedRowKey()).toBe("all");
          expect(field()).not.toHaveFocus();
        });

        it("names Escape Unfocus", async () => {
          await onRow();
          expect(bar("esc Unfocus")).toBeInTheDocument();
        });
      });

      describe("in the field, a row remembered", () => {
        it("leaves the caret's keys to the field, and the menu stays", async () => {
          await onRow();
          press({ key: "b" });
          expect(press({ key: "ArrowLeft" })).toBe(true);
          expect(press({ key: "ArrowRight" })).toBe(true);
          expect(press({ key: "Backspace" })).toBe(true);
          expect(press({ key: "a", metaKey: true })).toBe(true);
          expect(field()).toHaveFocus();
          expect(feedKeyboardFocus.take).not.toHaveBeenCalled();
        });

        it("the field emptied keeps the focus, and the list is whole", async () => {
          await onRow();
          press({ key: "b" });
          expect(rowLink(/alpha/)).toBeNull();
          filterTo("");
          expect(field()).toHaveFocus();
          expect(rowLink(/alpha/)).not.toBeNull();
          press({ key: "Escape" });
          expect(focusedRowKey()).toBe("tag:alpha");
        });

        it("no matches keep the focus in the field, and matches come back under it", async () => {
          await onRow();
          press({ key: "z" });
          expect(field()).toHaveFocus();
          expect(rowLink(/alpha/)).toBeNull();
          expect(rowLink(/beta/)).toBeNull();
          press({ key: "ArrowDown" });
          expect(field()).toHaveFocus();
          expect(focusedRowKey()).toBeNull();
          expect(feedKeyboardFocus.take).not.toHaveBeenCalled();
          expect(feedKeyboardFocus.release).not.toHaveBeenCalled();
          filterTo("be");
          expect(field()).toHaveFocus();
          expect(rowLink(/beta/)).not.toBeNull();
        });

        it("ArrowDown goes to the top row of the list, which can be Everything", async () => {
          await onRow();
          press({ key: "b" });
          filterTo("be");
          press({ key: "ArrowDown" });
          expect(focusedRowKey()).toBe("tag:beta");
          expect(field()).not.toHaveFocus();
          expect(field()).toHaveValue("be");
          press({ key: "ArrowUp" });
          filterTo("al");
          press({ key: "ArrowDown" });
          expect(focusedRowKey()).toBe("all");
        });

        it("ArrowUp does nothing", async () => {
          await onRow();
          press({ key: "b" });
          expect(press({ key: "ArrowUp" })).toBe(false);
          expect(field()).toHaveFocus();
          expect(focusedRowKey()).toBeNull();
        });

        it("Tab is the field's", async () => {
          await onRow();
          press({ key: "b" });
          expect(press({ key: "Tab", code: "Tab" })).toBe(true);
          expect(screen.queryByTestId("graph-view")).toBeNull();
        });

        it("Enter on an existing name opens it: the query stays, the caret too, and its row is the one to return to", async () => {
          await onRow("/", "__all__:2");
          press({ key: "A" });
          filterTo("ALPHA");
          press({ key: "Enter" });
          await waitFor(() => expect(grid()).toHaveTextContent("alpha:1"));
          expect(field()).toHaveFocus();
          expect(field()).toHaveValue("ALPHA");
          press({ key: "Escape" });
          expect(field()).toHaveValue("");
          expect(focusedRowKey()).toBe("tag:alpha");
        });

        it("Enter on a new name creates it: the query goes, the caret stays, and the row is still remembered", async () => {
          await onRow();
          press({ key: "G" });
          filterTo("Gamma");
          press({ key: "Enter" });
          await waitFor(() => expect(commandMocks.createChannel).toHaveBeenCalledWith("Gamma"));
          await waitFor(() => expect(field()).toHaveValue(""));
          expect(field()).toHaveFocus();
          expect(grid()).toHaveTextContent("alpha:1");
          press({ key: "Escape" });
          expect(focusedRowKey()).toBe("tag:alpha");
        });

        it("Enter on a refused name creates nothing", async () => {
          commandMocks.checkCollectionName.mockImplementationOnce(async () => "That name is taken.");
          await onRow();
          press({ key: "G" });
          filterTo("Gamma");
          press({ key: "Enter" });
          await waitFor(() => expect(commandMocks.checkCollectionName).toHaveBeenCalledWith(null, "Gamma"));
          await act(async () => undefined);
          expect(commandMocks.createChannel).not.toHaveBeenCalled();
          expect(field()).toHaveValue("Gamma");
          // The creation row opens with the name, at once on every level:
          // Enter opened it (SPEC_MOTION_LEVELS.md, С8, УД4, п. 8; user's
          // decision of 12.11.2026).
          await waitFor(() => {
            expect(document.querySelector("[data-sidebar-mock]")).toHaveAttribute("data-sidebar-mock-creating", "key");
          });
        });

        it("Enter in the empty field does nothing", async () => {
          await onRow();
          press({ key: "b" });
          filterTo("");
          expect(press({ key: "Enter" })).toBe(true);
          expect(field()).toHaveFocus();
          expect(commandMocks.createChannel).not.toHaveBeenCalled();
        });

        it("Escape returns to the row with the list whole, and the next one leaves as ever", async () => {
          await onRow();
          press({ key: "b" });
          filterTo("be");
          press({ key: "Escape" });
          expect(field()).toHaveValue("");
          expect(field()).not.toHaveFocus();
          expect(focusedRowKey()).toBe("tag:alpha");
          expect(rowLink(/alpha/)).not.toBeNull();
          expect(bar("esc Unfocus")).toBeInTheDocument();
          expect(feedKeyboardFocus.release).not.toHaveBeenCalled();
          press({ key: "Escape" });
          expect(focusedRowKey()).toBeNull();
          expect(feedKeyboardFocus.release).toHaveBeenCalledTimes(1);
        });

        it("the clear button keeps the caret through the press and the row remembered", async () => {
          await onRow();
          press({ key: "b" });
          const clear = screen.getByRole("button", { name: "Clear collection search" });
          expect(fireEvent.mouseDown(clear)).toBe(false);
          fireEvent.click(clear);
          expect(field()).toHaveValue("");
          expect(field()).toHaveFocus();
          press({ key: "Escape" });
          expect(focusedRowKey()).toBe("tag:alpha");
        });

        it("⌘⌥↑↓ does nothing", async () => {
          await onRow();
          press({ key: "b" });
          press({ key: "ArrowUp", metaKey: true, altKey: true });
          press({ key: "ArrowDown", metaKey: true, altKey: true });
          await act(async () => undefined);
          expect(grid()).toHaveTextContent("alpha:1");
          expect(field()).toHaveFocus();
          expect(focusedRowKey()).toBeNull();
        });

        it.each([
          ["isComposing", { key: "Enter", isComposing: true }],
          ["the key code WebKit reports", { key: "Enter", keyCode: 229 }],
        ])("a composing Enter does not act on the name, by %s", async (_name, init) => {
          await onRow();
          press({ key: "G" });
          filterTo("Gamma");
          press(init);
          await act(async () => undefined);
          expect(commandMocks.checkCollectionName).not.toHaveBeenCalledWith(null, "Gamma");
          expect(field()).toHaveValue("Gamma");
        });

        it("a composing Escape stays the input method's", async () => {
          await onRow();
          press({ key: "G" });
          press({ key: "Escape", isComposing: true });
          expect(field()).toHaveValue("G");
          expect(field()).toHaveFocus();
        });

        it("the pointer moving changes nothing, and the typing goes on", async () => {
          await onRow();
          press({ key: "b" });
          fireEvent.pointerMove(window, { clientX: 5, clientY: 5, movementX: 3 });
          fireEvent.pointerDown(document.querySelector("[data-bottom-action-bar]") as HTMLElement);
          expect(field()).toHaveFocus();
          press({ key: "Escape" });
          expect(focusedRowKey()).toBe("tag:alpha");
        });

        it("leaving the field keeps the query and forgets the row", async () => {
          await onRow();
          press({ key: "b" });
          act(() => field().blur());
          expect(field()).toHaveValue("b");
          expect(focusedRowKey()).toBeNull();
          expect(feedKeyboardFocus.release).toHaveBeenCalledTimes(1);
          act(() => field().focus());
          press({ key: "Escape" });
          expect(field()).toHaveValue("");
          expect(field()).toHaveFocus();
          expect(focusedRowKey()).toBeNull();
        });

        it("another window taking the keyboard for a while forgets nothing", async () => {
          await onRow();
          press({ key: "b" });
          fireEvent.blur(field());
          expect(document.activeElement).toBe(field());
          press({ key: "Escape" });
          expect(focusedRowKey()).toBe("tag:alpha");
        });

        it("shows the page's entries in the bar, the row's having gone", async () => {
          await onRow();
          press({ key: "b" });
          expect(entries().filter((id) => SIDEBAR_ENTRIES.includes(id))).toEqual([]);
          expect(entries()).toContain("navigate");
        });
      });

      describe("on a row, with a query", () => {
        it("walks the list it leaves and stops at its end; ArrowUp on its top row is the field's", async () => {
          await onFilteredRow("al");
          expect(focusedRowKey()).toBe("all");
          press({ key: "ArrowDown" });
          expect(focusedRowKey()).toBe("tag:alpha");
          press({ key: "ArrowDown" });
          expect(focusedRowKey()).toBe("tag:alpha");
          press({ key: "ArrowUp" });
          expect(focusedRowKey()).toBe("all");
          press({ key: "ArrowUp" });
          expect(focusedRowKey()).toBeNull();
          expect(field()).toHaveFocus();
          expect(field().selectionStart).toBe(2);
          expect(field().selectionEnd).toBe(2);
          // The row remembered is still the one the typing started on.
          press({ key: "Escape" });
          expect(focusedRowKey()).toBe("tag:alpha");
        });

        it("a character goes on with the query from the field, the row remembered staying", async () => {
          await onFilteredRow("be");
          expect(press({ key: "t" })).toBe(false);
          expect(field()).toHaveFocus();
          expect(field()).toHaveValue("bet");
          expect(focusedRowKey()).toBeNull();
          press({ key: "Escape" });
          expect(focusedRowKey()).toBe("tag:alpha");
        });

        it("a letter of the Russian layout goes on with it as well", async () => {
          await onFilteredRow("be");
          press({ key: "ф", code: "KeyA" });
          expect(field()).toHaveValue("beф");
          expect(field()).toHaveFocus();
        });

        it("a space goes on with it, a name may hold one", async () => {
          await onFilteredRow("be");
          press({ key: " " });
          expect(field()).toHaveFocus();
          expect(field()).toHaveValue("be ");
        });

        it("Backspace edits it from the field", async () => {
          await onFilteredRow("be");
          expect(press({ key: "Backspace" })).toBe(false);
          expect(field()).toHaveFocus();
          expect(field()).toHaveValue("b");
        });

        it("Enter in the feed opens the row: the focus and the query stay, and its row is the one to return to", async () => {
          await onFilteredRow("be");
          expect(bar("↵ Open")).toBeInTheDocument();
          press({ key: "Enter" });
          await waitFor(() => expect(grid()).toHaveTextContent("beta:1"));
          expect(focusedRowKey()).toBe("tag:beta");
          expect(field()).toHaveValue("be");
          press({ key: "Escape" });
          expect(field()).toHaveValue("");
          expect(focusedRowKey()).toBe("tag:beta");
          press({ key: "Escape" });
          expect(focusedRowKey()).toBeNull();
        });

        // Only Escape clears the query (user's decision of 15.11.2026): ArrowRight
        // goes back with the query in the field and the list filtered.
        it("ArrowRight on the current route's row goes back, the query and the filtered list staying", async () => {
          await onFilteredRow("alp");
          expect(focusedRowKey()).toBe("tag:alpha");
          expect(rowLink(/beta/)).toBeNull();
          expect(bar("→ Back")).toBeInTheDocument();
          press({ key: "ArrowRight" });
          expect(focusedRowKey()).toBeNull();
          expect(feedKeyboardFocus.take).toHaveBeenCalledTimes(1);
          expect(field()).toHaveValue("alp");
          expect(rowLink(/beta/)).toBeNull();
          // ArrowLeft lands on the current row, which the query shows, the query as it is.
          reachEdge();
          expect(focusedRowKey()).toBe("tag:alpha");
          expect(field()).toHaveValue("alp");
          // Escape still clears it: the list is whole, the focus stays on the row.
          press({ key: "Escape" });
          expect(field()).toHaveValue("");
          expect(rowLink(/beta/)).not.toBeNull();
          expect(focusedRowKey()).toBe("tag:alpha");
          press({ key: "Escape" });
          expect(focusedRowKey()).toBeNull();
        });

        it("ArrowRight on another row goes back without opening it, the query and the filtered list staying", async () => {
          await onFilteredRow("be");
          expect(focusedRowKey()).toBe("tag:beta");
          expect(rowLink(/alpha/)).toBeNull();
          expect(bar("→ Back")).toBeInTheDocument();
          press({ key: "ArrowRight" });
          expect(focusedRowKey()).toBeNull();
          expect(feedKeyboardFocus.take).toHaveBeenCalledTimes(1);
          await act(async () => undefined);
          expect(grid()).toHaveTextContent("alpha:1");
          expect(field()).toHaveValue("be");
          expect(rowLink(/alpha/)).toBeNull();
          // The query hides the current collection's row: ArrowLeft lands on the top
          // visible row, the query as it is (М1).
          reachEdge();
          expect(focusedRowKey()).toBe("tag:beta");
          expect(field()).toHaveValue("be");
        });

        it("ArrowRight with no element in the feed keeps the focus and the query", async () => {
          await onFilteredRow("be");
          feedKeyboardFocus.take.mockReturnValue(false);
          press({ key: "ArrowRight" });
          expect(focusedRowKey()).toBe("tag:beta");
          expect(field()).toHaveValue("be");
        });

        it("a click on a row keeps the query, as Enter does", async () => {
          await onFilteredRow("be");
          fireEvent.pointerDown(document.body);
          fireEvent.click(rowLink(/beta/) as HTMLElement);
          await waitFor(() => expect(grid()).toHaveTextContent("beta:1"));
          expect(field()).toHaveValue("be");
        });

        it("Escape returns to the remembered row, under the name Clear", async () => {
          await onFilteredRow("be");
          expect(bar("esc Clear")).toBeInTheDocument();
          press({ key: "Escape" });
          expect(field()).toHaveValue("");
          expect(focusedRowKey()).toBe("tag:alpha");
          expect(bar("esc Unfocus")).toBeInTheDocument();
        });

        it("esc Clear in the bar does what the key does", async () => {
          await onFilteredRow("be");
          fireEvent.click(bar("esc Clear"));
          expect(field()).toHaveValue("");
          expect(focusedRowKey()).toBe("tag:alpha");
        });

        it("with no row remembered, Escape clears the query and stays on the row", async () => {
          await renderAt("/channel/alpha", "alpha:1");
          act(() => field().focus());
          filterTo("alp");
          act(() => field().blur());
          reachEdge();
          expect(focusedRowKey()).toBe("tag:alpha");
          press({ key: "Escape" });
          expect(field()).toHaveValue("");
          expect(focusedRowKey()).toBe("tag:alpha");
          expect(feedKeyboardFocus.release).not.toHaveBeenCalled();
          press({ key: "Escape" });
          expect(focusedRowKey()).toBeNull();
          expect(feedKeyboardFocus.release).toHaveBeenCalledTimes(1);
        });

        it("⌘K opens the row's own menu, as with no query", async () => {
          await onFilteredRow("be");
          expect(bar("⌘K Open menu")).toBeInTheDocument();
        });

        it("the pointer ends the mode, the query staying and the row forgotten", async () => {
          await onFilteredRow("be");
          fireEvent.pointerDown(document.body);
          expect(focusedRowKey()).toBeNull();
          expect(field()).toHaveValue("be");
          expect(feedKeyboardFocus.release).toHaveBeenCalledTimes(1);
          act(() => field().focus());
          press({ key: "Escape" });
          expect(field()).toHaveFocus();
          expect(focusedRowKey()).toBeNull();
        });
      });

      describe("over an open element", () => {
        async function onFilteredElementRow() {
          await onElementRow();
          press({ key: "b" });
          filterTo("be");
          press({ key: "ArrowDown" });
          expect(focusedRowKey()).toBe("tag:beta");
        }

        it("Enter on a row toggles its connection, the query and the row remembered staying", async () => {
          await onFilteredElementRow();
          commandMocks.addTag.mockClear();
          expect(bar("↵ Connect")).toBeInTheDocument();
          press({ key: "Enter" });
          await waitFor(() => expect(commandMocks.addTag).toHaveBeenCalledWith("alpha-element", "beta"));
          expect(focusedRowKey()).toBe("tag:beta");
          expect(field()).toHaveValue("be");
          expect(hasElement()).toBe(true);
          press({ key: "Escape" });
          expect(field()).toHaveValue("");
          expect(focusedRowKey()).toBe("all");
          press({ key: "Escape" });
          expect(focusedRowKey()).toBeNull();
          expect(hasElement()).toBe(true);
        });

        it("ArrowRight on any row goes back to the element, the query and the filtered list staying", async () => {
          await onFilteredElementRow();
          const query = (field() as HTMLInputElement).value;
          expect(query).not.toBe("");
          expect(rowLink(/alpha/)).toBeNull();
          expect(bar("→ Back")).toBeInTheDocument();
          press({ key: "ArrowRight" });
          expect(focusedRowKey()).toBeNull();
          expect(hasElement()).toBe(true);
          expect(field()).toHaveValue(query);
          expect(rowLink(/alpha/)).toBeNull();
          expect(grid()).toHaveTextContent("__all__");
        });

        it("Enter in the field on an existing name opens it and the element closes, as a route does", async () => {
          await onElementRow();
          press({ key: "a" });
          filterTo("alpha");
          press({ key: "Enter" });
          await waitFor(() => expect(grid()).toHaveTextContent("alpha:1"));
          await waitFor(() => expect(hasElement()).toBe(false));
          expect(field()).toHaveFocus();
          press({ key: "Escape" });
          expect(focusedRowKey()).toBe("tag:alpha");
        });

        it("Enter in the field on a new name leaves the element and its connections alone", async () => {
          await onElementRow();
          commandMocks.addTag.mockClear();
          press({ key: "G" });
          filterTo("Gamma");
          press({ key: "Enter" });
          await waitFor(() => expect(commandMocks.createChannel).toHaveBeenCalledWith("Gamma"));
          await waitFor(() => expect(field()).toHaveValue(""));
          expect(hasElement()).toBe(true);
          expect(commandMocks.addTag).not.toHaveBeenCalled();
        });
      });

      describe("ArrowLeft with a query left in the field (М1)", () => {
        /** The query as a mouse leaves it: typed in the field, and the field left. */
        async function queryLeft(value: string, path = "/channel/alpha", feed = "alpha:1") {
          await renderAt(path, feed);
          act(() => field().focus());
          filterTo(value);
          act(() => field().blur());
        }

        it("lands on the top visible row when the query hides the current row, and the query stays", async () => {
          await queryLeft("be");
          reachEdge();
          expect(focusedRowKey()).toBe("tag:beta");
          expect(field()).toHaveValue("be");
          expect(field()).not.toHaveFocus();
          expect(bar("esc Clear")).toBeInTheDocument();
        });

        it("lands in the field with the caret after the text when no row matches, and the query stays", async () => {
          await queryLeft("zzz");
          reachEdge();
          expect(focusedRowKey()).toBeNull();
          expect(field()).toHaveFocus();
          expect(field()).toHaveValue("zzz");
          expect(field().selectionStart).toBe(3);
          expect(field().selectionEnd).toBe(3);
          // Its Escape comes to the current row of the whole list; the next one leaves.
          press({ key: "Escape" });
          expect(field()).toHaveValue("");
          expect(focusedRowKey()).toBe("tag:alpha");
          expect(feedKeyboardFocus.release).not.toHaveBeenCalled();
          press({ key: "Escape" });
          expect(focusedRowKey()).toBeNull();
          expect(feedKeyboardFocus.release).toHaveBeenCalledTimes(1);
        });

        it("does the same from an open element", async () => {
          await queryLeft("be", "/", "__all__:2");
          fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
          await waitFor(() => expect(hasElement()).toBe(true));
          fireEvent.keyDown(window, { key: "ArrowLeft" });
          expect(focusedRowKey()).toBe("tag:beta");
          expect(field()).toHaveValue("be");
          expect(hasElement()).toBe(true);
        });

        it("does the same from the graph", async () => {
          await queryLeft("zzz");
          fireEvent.keyDown(window, { key: "Tab" });
          await screen.findByTestId("graph-view");
          fireEvent.keyDown(document.body, { key: "ArrowLeft" });
          expect(field()).toHaveFocus();
          expect(field().selectionStart).toBe(3);
          expect(field()).toHaveValue("zzz");
        });

        it.each([
          ["be", "tag:beta", false],
          ["zzz", null, true],
        ])("a hidden sidebar opens for it and shows the query %s", async (value, row, inField) => {
          sidebarResizeState.collapsed = true;
          sidebarResizeState.toggleCollapsed.mockClear();
          await onRow();
          press({ key: "x" });
          filterTo(value);
          act(() => field().blur());
          fireEvent.click(bar("⌃⌘S Hide Sidebar"));
          expect(bar("⌃⌘S Show Sidebar")).toBeInTheDocument();
          expect(screen.queryByRole("textbox", { name: "Find or create collection" })).toBeNull();

          reachEdge();
          expect(bar("⌃⌘S Hide Sidebar")).toBeInTheDocument();
          expect(field()).toHaveValue(value);
          expect(focusedRowKey()).toBe(row);
          expect(document.activeElement === field()).toBe(inField);
          expect(sidebarResizeState.toggleCollapsed).not.toHaveBeenCalled();
          expect(commandMocks.setWindowSidebar).not.toHaveBeenCalled();
        });
      });

      describe("a sidebar shown for the keyboard (М8)", () => {
        it("stays through Enter in the field and goes as the focus leaves it, storing nothing", async () => {
          sidebarResizeState.collapsed = true;
          sidebarResizeState.toggleCollapsed.mockClear();
          await onRow("/", "__all__:2");
          expect(bar("⌃⌘S Hide Sidebar")).toBeInTheDocument();
          press({ key: "A" });
          filterTo("alpha");
          press({ key: "Enter" });
          await waitFor(() => expect(grid()).toHaveTextContent("alpha:1"));
          expect(bar("⌃⌘S Hide Sidebar")).toBeInTheDocument();
          expect(field()).toHaveFocus();
          press({ key: "Escape" });
          expect(focusedRowKey()).toBe("tag:alpha");
          expect(bar("⌃⌘S Hide Sidebar")).toBeInTheDocument();
          press({ key: "Escape" });
          expect(focusedRowKey()).toBeNull();
          expect(bar("⌃⌘S Show Sidebar")).toBeInTheDocument();
          expect(sidebarResizeState.toggleCollapsed).not.toHaveBeenCalled();
          expect(commandMocks.setWindowSidebar).not.toHaveBeenCalled();
        });

        it("goes on ArrowRight, the route staying and the query seen at its next showing", async () => {
          sidebarResizeState.collapsed = true;
          await onFilteredRow("al");
          expect(focusedRowKey()).toBe("all");
          press({ key: "ArrowRight" });
          expect(bar("⌃⌘S Show Sidebar")).toBeInTheDocument();
          expect(grid()).toHaveTextContent("alpha:1");
          reachEdge();
          expect(focusedRowKey()).toBe("tag:alpha");
          expect(field()).toHaveValue("al");
        });

        it("over the feed the panel goes on Enter in the field and on a row", async () => {
          sidebarResizeState.collapsed = true;
          const narrowWindow = window.innerWidth;
          window.innerWidth = 500;
          try {
            await onRow("/", "__all__:2");
            press({ key: "A" });
            expect(document.querySelector("[data-sidebar-overlay-panel]")).toContainElement(field());
            filterTo("alpha");
            press({ key: "Enter" });
            await waitFor(() => expect(grid()).toHaveTextContent("alpha:1"));
            expect(document.querySelector("[data-sidebar-overlay]")).toBeNull();

            reachEdge();
            expect(focusedRowKey()).toBe("tag:alpha");
            expect(document.querySelector("[data-sidebar-overlay]")).not.toBeNull();
            press({ key: "Enter" });
            expect(focusedRowKey()).toBeNull();
            expect(document.querySelector("[data-sidebar-overlay]")).toBeNull();
            expect(commandMocks.setWindowSidebar).not.toHaveBeenCalled();
          } finally {
            window.innerWidth = narrowWindow;
          }
        });
      });
    });

    it("esc Unfocus takes the focus off, and nothing is focused", async () => {
      await renderAt("/", "__all__:2");
      reachEdge();
      fireEvent.click(bar("esc Unfocus"));
      expect(focusedRowKey()).toBeNull();
      expect(feedKeyboardFocus.release).toHaveBeenCalledTimes(1);
      expect(feedKeyboardFocus.take).not.toHaveBeenCalled();
    });

    it("the keys do what the bar's entries do", async () => {
      await renderAt("/", "__all__:2");
      reachEdge();
      fireEvent.keyDown(window, { key: "ArrowRight" });
      expect(feedKeyboardFocus.take).toHaveBeenCalledTimes(1);
      expect(focusedRowKey()).toBeNull();
    });

    it("returns to the page as the sidebar is hidden", async () => {
      const { rerender } = await renderAt("/", "__all__:2");
      reachEdge();
      sidebarResizeState.collapsed = true;
      rerender(tree("/"));
      await waitFor(() => expect(focusedRowKey()).toBeNull());
      expect(feedKeyboardFocus.take).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("grid-keyboard-disabled")).toHaveTextContent("false");
    });

    it("moves with the route under ⌘⌥↑↓", async () => {
      await renderAt("/", "__all__:2");
      reachEdge();
      fireEvent.keyDown(window, { key: "ArrowDown", metaKey: true, altKey: true });
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha"));
      expect(focusedRowKey()).toBe("tag:alpha");
    });

    it("ends on Tab to the graph", async () => {
      await renderAt("/", "__all__:2");
      reachEdge();
      fireEvent.keyDown(window, { key: "Tab" });
      expect(await screen.findByTestId("graph-view")).toBeInTheDocument();
      await waitFor(() => expect(focusedRowKey()).toBeNull());
      expect(entries().filter((id) => SIDEBAR_ENTRIES.includes(id))).toEqual([]);
    });

    describe("from the graph (SPEC_KEYBOARD.md, «Graph»)", () => {
      const field = () => screen.getByRole("textbox", { name: "Find or create collection" }) as HTMLInputElement;
      const graph = () => screen.getByTestId("graph-view");
      async function onGraph(path = "/channel/alpha", feed = "alpha:1") {
        await renderAt(path, feed);
        fireEvent.keyDown(window, { key: "Tab" });
        await screen.findByTestId("graph-view");
      }

      it("ArrowLeft goes to the current route's row, with the bar's labels of the feed", async () => {
        await onGraph();
        fireEvent.keyDown(document.body, { key: "ArrowLeft" });
        expect(focusedRowKey()).toBe("tag:alpha");
        expect(entries().filter((id) => SIDEBAR_ENTRIES.includes(id))).toEqual(SIDEBAR_ENTRIES);
        expect(bar("↵ Open")).toBeInTheDocument();
        expect(bar("→ Back")).toBeInTheDocument();
        expect(bar("esc Unfocus")).toBeInTheDocument();
        fireEvent.keyDown(document.body, { key: "ArrowDown" });
        expect(focusedRowKey()).toBe("tag:beta");
        expect(bar("→ Back")).toBeInTheDocument();
      });

      it("→ Back and Escape return to the graph with nothing focused, and the feed takes no element", async () => {
        await onGraph();
        fireEvent.keyDown(document.body, { key: "ArrowLeft" });
        fireEvent.keyDown(document.body, { key: "ArrowRight" });
        expect(focusedRowKey()).toBeNull();
        fireEvent.keyDown(document.body, { key: "ArrowLeft" });
        expect(focusedRowKey()).toBe("tag:alpha");
        fireEvent.keyDown(document.body, { key: "Escape" });
        expect(focusedRowKey()).toBeNull();
        expect(graph()).toBeInTheDocument();
        expect(feedKeyboardFocus.take).not.toHaveBeenCalled();
      });

      it("→ on another row returns to the graph too: it opens nothing, and nothing is focused", async () => {
        await onGraph();
        fireEvent.keyDown(document.body, { key: "ArrowLeft" });
        fireEvent.keyDown(document.body, { key: "ArrowDown" });
        expect(focusedRowKey()).toBe("tag:beta");
        fireEvent.keyDown(document.body, { key: "ArrowRight" });
        expect(focusedRowKey()).toBeNull();
        await act(async () => undefined);
        expect(graph()).toHaveTextContent("alpha");
        expect(graph()).not.toHaveTextContent("beta");
        expect(screen.queryByTestId("grid")).toBeNull();
        expect(feedKeyboardFocus.take).not.toHaveBeenCalled();
      });

      it("Enter opens the row in the graph, and the focus stays on it", async () => {
        await onGraph();
        fireEvent.keyDown(document.body, { key: "ArrowLeft" });
        fireEvent.keyDown(document.body, { key: "ArrowDown" });
        fireEvent.keyDown(document.body, { key: "Enter" });
        await waitFor(() => expect(graph()).toHaveTextContent("beta"));
        expect(focusedRowKey()).toBe("tag:beta");
        expect(screen.queryByTestId("grid")).toBeNull();
        expect(bar("→ Back")).toBeInTheDocument();
      });

      it("opens a hidden sidebar for the visit, and it goes as the focus leaves, storing nothing", async () => {
        sidebarResizeState.collapsed = true;
        sidebarResizeState.toggleCollapsed.mockClear();
        await onGraph();
        expect(bar("⌃⌘S Show Sidebar")).toBeInTheDocument();
        fireEvent.keyDown(document.body, { key: "ArrowLeft" });
        expect(focusedRowKey()).toBe("tag:alpha");
        expect(bar("⌃⌘S Hide Sidebar")).toBeInTheDocument();
        fireEvent.keyDown(document.body, { key: "ArrowRight" });
        expect(bar("⌃⌘S Show Sidebar")).toBeInTheDocument();
        expect(sidebarResizeState.toggleCollapsed).not.toHaveBeenCalled();
        expect(commandMocks.setWindowSidebar).not.toHaveBeenCalled();
      });

      it("typing works from a row, and ArrowDown from the field lands on the top row", async () => {
        await onGraph();
        fireEvent.keyDown(document.body, { key: "ArrowLeft" });
        fireEvent.keyDown(document.body, { key: "ф", code: "KeyA" });
        expect(field()).toHaveFocus();
        expect(field()).toHaveValue("ф");
        expect(focusedRowKey()).toBeNull();
        fireEvent.change(field(), { target: { value: "be" } });
        fireEvent.keyDown(field(), { key: "ArrowDown" });
        expect(focusedRowKey()).toBe("tag:beta");
        expect(field()).not.toHaveFocus();
        expect(field()).not.toHaveAttribute("aria-activedescendant");
        fireEvent.keyDown(document.body, { key: "Escape" });
        expect(field()).toHaveValue("");
        expect(focusedRowKey()).toBe("tag:alpha");
      });

      it("ArrowDown from the field works after ⇧⌘F too", async () => {
        await onGraph();
        fireEvent.keyDown(window, { key: "F", code: "KeyF", metaKey: true, shiftKey: true });
        await waitFor(() => expect(field()).toHaveFocus());
        fireEvent.change(field(), { target: { value: "alp" } });
        fireEvent.keyDown(field(), { key: "ArrowDown" });
        expect(focusedRowKey()).toBe("tag:alpha");
        fireEvent.keyDown(document.body, { key: "Enter" });
        await waitFor(() => expect(graph()).toHaveTextContent("alpha"));
        expect(focusedRowKey()).toBe("tag:alpha");
      });

      it("Tab to the feed ends the visit with nothing focused, and the sidebar goes", async () => {
        sidebarResizeState.collapsed = true;
        await onGraph();
        fireEvent.keyDown(document.body, { key: "ArrowLeft" });
        expect(bar("⌃⌘S Hide Sidebar")).toBeInTheDocument();
        fireEvent.keyDown(document.body, { key: "Tab" });
        await screen.findByTestId("grid");
        await waitFor(() => expect(focusedRowKey()).toBeNull());
        expect(feedKeyboardFocus.take).not.toHaveBeenCalled();
        expect(bar("⌃⌘S Show Sidebar")).toBeInTheDocument();
      });
    });
  });

  it("stops switching channels while the sidebar is collapsed", async () => {
    sidebarResizeState.collapsed = true;
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    // Stepping through a list nobody can see moves the feed with no way to tell
    // where it landed in the order.
    fireEvent.keyDown(window, { key: "ArrowDown", metaKey: true, altKey: true });
    await act(async () => {
      await Promise.resolve();
    });

    expect(commandMocks.listGridElements).not.toHaveBeenCalledWith("alpha", 0, 200);
    expect(bottomBarEntry("Switch collection")).toBeNull();
  });

  it("offers New Collection in the bottom bar only with the sidebar shown", async () => {
    sidebarResizeState.collapsed = true;
    const { unmount } = render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    expect(bottomBarEntry("New Collection")).toBeNull();
    unmount();

    sidebarResizeState.collapsed = false;
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    expect(bottomBarEntry("New Collection")).not.toBeNull();
  });

  it("withdraws Navigate while an element is open, where arrows do nothing", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    expect(bottomBarEntry("Navigate")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
    await waitFor(() => {
      expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element");
    });

    expect(bottomBarEntry("Navigate")).toBeNull();
  });

  it("does not expose or open the removed global Search command", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    expect(screen.queryByRole("button", { name: "Search" })).not.toBeInTheDocument();
    expect(screen.getByTestId("grid-keyboard-disabled")).toHaveTextContent("false");

    fireEvent.keyDown(window, { key: "k", metaKey: true });

    expect(screen.getByTestId("grid-keyboard-disabled")).toHaveTextContent("false");
    expect(screen.queryByRole("button", { name: "Search" })).not.toBeInTheDocument();
  });

  it("keeps the top chrome search component unrendered while preserving the chrome divider", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    const topSidebarSegment = document.querySelector("[data-app-top-sidebar-segment]") as HTMLElement | null;
    expect(topSidebarSegment?.parentElement).toHaveAttribute("data-top-row-surface", "");
    expect(topSidebarSegment).toHaveStyle({ width: "var(--sidebar-width)" });
    // The segment ends with the sidebar's edge, a line of the row (DESIGN_SYSTEM.md, «Поверхность ряда»).
    expect(topSidebarSegment?.querySelector(':scope > [data-top-row-line="sidebar-edge"]')).toBeInTheDocument();
    const spaceSwitcher = topSidebarSegment?.querySelector("[data-vault-switcher]") as HTMLElement | null;
    expect(spaceSwitcher).toHaveAttribute("data-vault-switcher-surface", "topChrome");
    expect(spaceSwitcher).toHaveTextContent("vault");
    // The space switcher opens the row; one separator parts it from the filter.
    expect(topSidebarSegment?.querySelector("[data-top-chrome-space-separator]")).toBeNull();
    expect(topSidebarSegment?.querySelector("[data-top-chrome-search-separator]")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Find elements" })).not.toBeInTheDocument();
    expect(document.querySelector("[data-main-search-top-bar]")).toBeNull();
  });

  // Beside the open sidebar the row starts with the space switcher; with the
  // sidebar collapsed, with the place's name (SPEC_TABS.md, В43; user's
  // decision of 11.11.2026).
  it("starts the tab page's row with the space switcher or, the sidebar collapsed, the place: the traffic lights and the sidebar button live in the tab bar (В43)", async () => {
    for (const collapsed of [false, true]) {
      sidebarResizeState.collapsed = collapsed;
      const { unmount } = render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => {
        expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
      });

      const header = document.querySelector("header") as HTMLElement;
      expect(header.querySelector("[data-traffic-light-reserve]")).toBeNull();
      expect(header.querySelector("[data-top-chrome-sidebar-toggle]")).toBeNull();
      expect(header.querySelector("[data-top-chrome-space-separator]")).toBeNull();
      const segment = header.querySelector("[data-app-top-sidebar-segment]") as HTMLElement;
      // Nothing of the window's own stands before it in the row.
      expect(header.firstElementChild).toBe(segment);
      if (collapsed) {
        expect(segment).toBeEmptyDOMElement();
        expect(header.querySelector("[data-vault-switcher]")).toBeNull();
        expect(segment.nextElementSibling?.firstElementChild).toBe(
          topPlace("Everything").closest("[data-top-collection-switcher-slot]"),
        );
      } else {
        const switcher = segment.querySelector("[data-vault-switcher]") as HTMLElement;
        expect(switcher).not.toBeNull();
        expect(segment.firstElementChild?.contains(switcher)).toBe(true);
      }
      unmount();
    }
    sidebarResizeState.collapsed = false;
  });

  it("switches the main view through the secondary segmented control", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    const viewSwitcher = document.querySelector("[data-main-view-mode-switcher]") as HTMLElement;
    fireEvent.click(within(viewSwitcher).getByRole("tab", { name: "Graph" }));

    // The tab remembers its mode; nothing app-wide does (SPEC_TABS.md, В78).
    expect(localStorage.getItem("mine.mainViewMode")).toBeNull();
    expect(await screen.findByTestId("graph-view")).toHaveTextContent("__all__");
    expect(screen.queryByTestId("grid")).not.toBeInTheDocument();
    const graphSwitcher = document.querySelector("[data-main-view-mode-switcher]") as HTMLElement;
    expect(within(graphSwitcher).getByRole("tab", { name: "Graph" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    fireEvent.click(within(graphSwitcher).getByRole("tab", { name: "Grid" }));

    expect(localStorage.getItem("mine.mainViewMode")).toBeNull();
    expect(await screen.findByTestId("grid")).toHaveTextContent("__all__:2");
  });

  describe("the places the window is dragged by (SPEC_TABS.md, В88)", () => {
    async function page() {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
    }

    /** A press that travels past the chrome's threshold, or lets go where it
     *  began, and the click the browser sends after either. */
    function press(node: Element) {
      fireEvent.pointerDown(node, { button: 0, pointerId: 3, clientX: 50, clientY: 10 });
      const end = (x: number) => {
        fireEvent.pointerUp(window, { pointerId: 3, clientX: x, clientY: 10 });
        fireEvent.click(node);
      };
      return {
        drag: () => {
          fireEvent.pointerMove(window, { pointerId: 3, clientX: 62, clientY: 10, buttons: 1 });
          end(62);
        },
        release: () => end(50),
      };
    }

    it("drags the window by the top row's empty room, names and controls, and none of them acts", async () => {
      await page();
      const row = document.querySelector<HTMLElement>("header[data-chrome-separator]")!;
      const targets = [
        row,
        document.querySelector<HTMLElement>("[data-app-top-sidebar-segment]")!,
        document.querySelector<HTMLElement>("[data-vault-switcher]")!,
        screen.getByRole("button", { name: "New Collection" }),
        document.querySelector<HTMLElement>("[data-top-collection-name]")!,
        within(row).getByRole("tab", { name: "Graph" }),
        within(row).getByRole("button", { name: "Display options" }),
      ];
      for (const target of targets) press(target).drag();
      expect(commandMocks.startWindowDrag).toHaveBeenCalledTimes(targets.length);
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
      expect(screen.queryByTestId("graph-view")).not.toBeInTheDocument();
      expect(screen.getByTestId("grid")).toBeInTheDocument();
    });

    it("keeps a press that stays the control's own: Display opens, Graph is chosen", async () => {
      await page();
      const row = document.querySelector<HTMLElement>("header[data-chrome-separator]")!;
      press(within(row).getByRole("button", { name: "Display options" })).release();
      const menu = await screen.findByRole("menu");
      fireEvent.keyDown(menu, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
      press(within(row).getByRole("tab", { name: "Graph" })).release();
      expect(await screen.findByTestId("graph-view")).toBeInTheDocument();
      expect(commandMocks.startWindowDrag).not.toHaveBeenCalled();
    });

    it("does not switch the view on the press alone, before it is known to be a click", async () => {
      await page();
      const row = document.querySelector<HTMLElement>("header[data-chrome-separator]")!;
      fireEvent.mouseDown(within(row).getByRole("tab", { name: "Graph" }), { button: 0 });
      expect(screen.queryByTestId("graph-view")).not.toBeInTheDocument();
    });

    it("never drags the window from the filter's field: there a press selects text", async () => {
      await page();
      press(screen.getByRole("textbox", { name: "Find or create collection" })).drag();
      expect(commandMocks.startWindowDrag).not.toHaveBeenCalled();
    });

    it("passes a double click on the top row's empty room to the window, and none on a control", async () => {
      await page();
      const row = document.querySelector<HTMLElement>("header[data-chrome-separator]")!;
      fireEvent.doubleClick(within(row).getByRole("button", { name: "Display options" }));
      fireEvent.doubleClick(screen.getByRole("textbox", { name: "Find or create collection" }));
      expect(commandMocks.chromeDoubleClick).not.toHaveBeenCalled();
      fireEvent.doubleClick(row);
      expect(commandMocks.chromeDoubleClick).toHaveBeenCalledTimes(1);
    });

    it("drags the window by the bottom bar: an entry pressed and dragged does not run, a click runs it", async () => {
      await page();
      const bar = document.querySelector<HTMLElement>("[data-bottom-action-bar]")!;
      press(bar).drag();
      press(within(bar).getByRole("button", { name: "⌃⌘S Hide Sidebar" })).drag();
      expect(commandMocks.startWindowDrag).toHaveBeenCalledTimes(2);
      expect(sidebarResizeState.toggleCollapsed).not.toHaveBeenCalled();

      commandMocks.startWindowDrag.mockClear();
      press(within(bar).getByRole("button", { name: "⌃⌘S Hide Sidebar" })).release();
      expect(sidebarResizeState.toggleCollapsed).toHaveBeenCalledTimes(1);
      expect(commandMocks.startWindowDrag).not.toHaveBeenCalled();
    });

    it("passes a double click on the bottom bar's empty room to the window, and none on an entry", async () => {
      await page();
      const bar = document.querySelector<HTMLElement>("[data-bottom-action-bar]")!;
      fireEvent.doubleClick(within(bar).getByRole("button", { name: "⌃⌘S Hide Sidebar" }));
      expect(commandMocks.chromeDoubleClick).not.toHaveBeenCalled();
      fireEvent.doubleClick(bar);
      expect(commandMocks.chromeDoubleClick).toHaveBeenCalledTimes(1);
    });
  });

  describe("the graph's Display panel (SPEC_GRAPH_VIEW.md, «Панель графа»)", () => {
    afterEach(() => {
      localStorage.clear();
      reloadGraphPreferences();
    });

    function graphPreferencesShown(): unknown {
      return JSON.parse(screen.getByTestId("graph-view").getAttribute("data-graph-preferences") ?? "null");
    }

    async function openDisplayPanel(): Promise<HTMLElement> {
      fireEvent.keyDown(screen.getByRole("button", { name: "Display options" }), { key: "ArrowDown" });
      return screen.findByRole("menu");
    }

    async function closeDisplayPanel(menu: HTMLElement) {
      fireEvent.keyDown(menu, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    }

    function switchView(name: "Grid" | "Graph") {
      const switcher = document.querySelector("[data-main-view-mode-switcher]") as HTMLElement;
      fireEvent.click(within(switcher).getByRole("tab", { name }));
    }

    it("opens the feed's panel in Grid and the graph's in Graph, and a switch reaches the graph at once", async () => {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => {
        expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
      });

      let menu = await openDisplayPanel();
      expect(menu).toHaveAttribute("data-display-panel", "feed");
      expect(within(menu).getByRole("group", { name: "Sort" })).toBeInTheDocument();
      // The graph's switches are not here (the trial «Sidebar columns» is, PLAN 47.6).
      expect(within(menu).queryByRole("menuitemcheckbox", { name: "Wikilinks" })).not.toBeInTheDocument();
      await closeDisplayPanel(menu);

      switchView("Graph");
      expect(await screen.findByTestId("graph-view")).toBeInTheDocument();
      expect(graphPreferencesShown()).toEqual({ include_wikilinks: true, include_related_notes: true });

      menu = await openDisplayPanel();
      expect(menu).toHaveAttribute("data-display-panel", "graph");
      expect(within(menu).getByRole("group", { name: "Links" })).toBeInTheDocument();
      expect(within(menu).queryByRole("group", { name: "Sort" })).not.toBeInTheDocument();
      expect(within(menu).queryByText("Collections")).not.toBeInTheDocument();

      fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "Wikilinks" }));

      // The page's own announcement comes back to it and changes nothing.
      await waitFor(() => {
        expect(graphPreferencesShown()).toEqual({ include_wikilinks: false, include_related_notes: true });
      });
      expect(screen.getByRole("menu")).toBe(menu);
      expect(JSON.parse(localStorage.getItem(GRAPH_PREFERENCES_STORAGE_KEY) ?? "null")).toEqual({
        include_wikilinks: false,
        include_related_notes: true,
      });

      await closeDisplayPanel(menu);
      switchView("Grid");
      expect(await screen.findByTestId("grid")).toBeInTheDocument();
      menu = await openDisplayPanel();
      expect(menu).toHaveAttribute("data-display-panel", "feed");
    });

    it("hands the graph what another window switched, and never a stored wish to hide collections", async () => {
      localStorage.setItem(
        GRAPH_PREFERENCES_STORAGE_KEY,
        JSON.stringify({ include_collections: false, include_wikilinks: true, include_related_notes: false }),
      );
      reloadGraphPreferences();
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => {
        expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
      });
      switchView("Graph");
      expect(await screen.findByTestId("graph-view")).toBeInTheDocument();
      expect(graphPreferencesShown()).toEqual({ include_wikilinks: true, include_related_notes: false });

      // The Settings window switched both; its write may reach this page's
      // storage after the event, so the event carries the value.
      act(() => {
        window.dispatchEvent(new CustomEvent("settings-changed", {
          detail: {
            payload: {
              key: GRAPH_PREFERENCES_STORAGE_KEY,
              value: JSON.stringify({ include_wikilinks: false, include_related_notes: true }),
            },
          },
        }));
      });

      expect(graphPreferencesShown()).toEqual({ include_wikilinks: false, include_related_notes: true });
      const menu = await openDisplayPanel();
      expect(within(menu).getByRole("menuitemcheckbox", { name: "Wikilinks" }))
        .toHaveAttribute("aria-checked", "false");
      expect(within(menu).getByRole("menuitemcheckbox", { name: "Related notes" }))
        .toHaveAttribute("aria-checked", "true");
    });

    it("hands the graph the way a collection off the graph enters, as the Settings window chose it (SPEC_GRAPH_VIEW.md, ВК1–ВК8)", async () => {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => {
        expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
      });
      switchView("Graph");
      expect(await screen.findByTestId("graph-view")).toHaveAttribute("data-collection-entry", "center");

      act(() => {
        window.dispatchEvent(new CustomEvent("settings-changed", {
          detail: { payload: { key: GRAPH_COLLECTION_ENTRY_STORAGE_KEY, value: "pan" } },
        }));
      });

      expect(screen.getByTestId("graph-view")).toHaveAttribute("data-collection-entry", "pan");
      localStorage.removeItem(GRAPH_COLLECTION_ENTRY_STORAGE_KEY);
      act(() => reloadGraphCollectionEntry());
    });
  });

  it("narrows the bar to selection commands while a selection exists", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    expect(bottomBarEntry("Navigate")).not.toBeNull();

    fireEvent.click(screen.getByText("Report selection"));

    // Navigation leaves, the selection's own command arrives.
    expect(bottomBarEntry("Navigate")).toBeNull();
    expect(bottomBarEntry("Switch collection")).toBeNull();
    const clearEntry = bottomBarEntry("Clear selection");
    expect(clearEntry).not.toBeNull();

    // Pressing it clears the selection, and the bar returns to navigation.
    fireEvent.click(clearEntry!);
    expect(bottomBarEntry("Clear selection")).toBeNull();
    expect(bottomBarEntry("Navigate")).not.toBeNull();
  });

  it("hides bar entries by worth when the window is too narrow", async () => {
    // jsdom lays nothing out, so the bar's own measurement is fed real numbers:
    // clientWidth is the 320px window, scrollWidth is what the still-visible
    // entries add up to. This drives the production path — show all, then hide
    // by priority while the bar still overflows.
    const widths = new Map<string, number>([
      ["toggle-sidebar", 150],
      ["new-collection", 150],
      ["switch-collection", 170],
      ["navigate", 110],
      ["find-elements", 150],
      ["settings", 100],
    ]);
    const client = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollWidth");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute("data-bottom-action-bar") ? 320 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
      configurable: true,
      get(this: HTMLElement) {
        if (!this.hasAttribute("data-bottom-action-bar")) return 0;
        return Array.from(this.querySelectorAll<HTMLElement>("[data-bar-entry]"))
          .filter((slot) => slot.style.display !== "none")
          .reduce((sum, slot) => sum + (widths.get(slot.dataset.barEntry!) ?? 100), 0);
      },
    });

    try {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => {
        expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
      });

      const bar = () => document.querySelector("[data-bottom-action-bar]") as HTMLElement;
      const shown = () => Array.from(bar().querySelectorAll<HTMLElement>("[data-bar-entry]"))
        .filter((node) => node.style.display !== "none")
        .map((node) => node.dataset.barEntry!);

      await waitFor(() => {
        expect(shown()).not.toContain("navigate");
      });
      const visible = shown();
      // Reference entries go first, then the learned commands.
      expect(visible).not.toContain("switch-collection");
      expect(visible).not.toContain("settings");
      // And what is left actually fits — the whole point of the rule.
      expect(bar().scrollWidth).toBeLessThanOrEqual(bar().clientWidth);
    } finally {
      // jsdom may not define these at all; leaving a stub behind would make
      // every later test think the bar overflows.
      if (client) Object.defineProperty(HTMLElement.prototype, "clientWidth", client);
      else Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
      if (scroll) Object.defineProperty(HTMLElement.prototype, "scrollWidth", scroll);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollWidth");
    }
  });

  it("never squeezes an entry: it is whole or it is gone", async () => {
    // Narrowing must not shrink a control into a clipped stub. Every entry
    // holds its natural width (shrink-0) and leaves the bar entirely when it
    // no longer fits.
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    const bar = document.querySelector("[data-bottom-action-bar]") as HTMLElement;
    const slots = Array.from(bar.querySelectorAll<HTMLElement>("[data-bar-entry]"));
    expect(slots.length).toBeGreaterThan(0);
    for (const slot of slots) {
      expect(slot.className, `${slot.dataset.barEntry} may be squeezed`).toContain("shrink-0");
      // Hiding is all-or-nothing: the only style the overflow rule applies is
      // display, never a width or a clip.
      expect(slot.getAttribute("style") ?? "").not.toMatch(/width|max-width|overflow|clip/);
    }
    expect(bar.className).not.toContain("overflow-x-auto");
  });

  it("marks every hideable bar entry with a decided hide priority", async () => {
    const { BAR_HIDE_PRIORITIES } = await import("@/lib/bottomBarOverflow");
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    const bar = document.querySelector("[data-bottom-action-bar]") as HTMLElement;
    const hideable = Array.from(bar.querySelectorAll<HTMLElement>("[data-bar-entry]"))
      .map((node) => node.dataset.barEntry!);
    expect(hideable.length).toBeGreaterThan(0);
    for (const id of hideable) {
      expect(BAR_HIDE_PRIORITIES[id], `${id} has no hide priority`).toBeTypeOf("number");
    }
    // Escape is known everywhere, so its entries hide like any other — before
    // the commands that can only be learned from this bar.
    expect(BAR_HIDE_PRIORITIES["close-element"]!)
      .toBeLessThan(BAR_HIDE_PRIORITIES["open-focused"]!);
    expect(BAR_HIDE_PRIORITIES["clear-selection"]!)
      .toBeLessThan(BAR_HIDE_PRIORITIES["element-menu"]!);
  });

  it("hands the chrome row to the selection while one exists", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    const selectionLayer = () =>
      document.querySelector("[data-secondary-selection-bar]") as HTMLElement;
    expect(selectionLayer()).toHaveAttribute("data-entered", "false");

    fireEvent.click(screen.getByText("Report selection"));
    expect(selectionLayer()).toHaveAttribute("data-entered", "true");
    // The selection lives in the row over the feed and replaces only its
    // ordinary content.
    expect(selectionLayer().closest("[data-main-secondary-top-bar-content-segment]"))
      .not.toBeNull();
    const layers = document.querySelectorAll("[data-main-secondary-main-layer]");
    expect(layers).toHaveLength(1);
    expect(layers[0]).toHaveAttribute("data-entered", "false");

    // The ground does not move: a selection swaps the half's content, not the
    // row's surface — fills compute from the surface, so they stay consistent.
    const bar = document.querySelector("header.chrome-row");
    expect(bar).toHaveAttribute("data-top-row-surface", "");
    expect(bar).not.toHaveClass("bg-accent");

    fireEvent.click(bottomBarEntry("Clear selection")!);
    expect(selectionLayer()).toHaveAttribute("data-entered", "false");
  });

  it("keeps Settings at the far right edge of the bar", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    const bar = document.querySelector("[data-bottom-action-bar]") as HTMLElement;
    const labels = Array.from(bar.querySelectorAll("button")).map((b) => b.textContent ?? "");
    const findIndex = labels.findIndex((label) => label.includes("Find elements"));
    const settingsIndex = labels.findIndex((label) => label.includes("Settings"));
    expect(findIndex).toBeGreaterThan(-1);
    expect(settingsIndex).toBeGreaterThan(findIndex);
    expect(settingsIndex).toBe(labels.length - 1);
  });

  it("sends Command-slash to the Shortcuts settings instead of an overlay", async () => {
    // The list lives where it can also be changed; a second copy as an overlay
    // would be one more place to keep true.
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    fireEvent.keyDown(window, { key: "/", metaKey: true });

    await waitFor(() => {
      expect(commandMocks.openSettingsWindow).toHaveBeenCalledWith("shortcuts");
    });
    expect(document.querySelector("[data-commands-overlay]")).not.toBeInTheDocument();
    expect(bottomBarEntry("Commands")).toBeNull();
  });

  it("cycles Grid and Graph with plain Tab", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    fireEvent.keyDown(window, { key: "Tab" });
    expect(await screen.findByTestId("graph-view")).toBeInTheDocument();
    // The tab remembers its mode; nothing app-wide does (SPEC_TABS.md, В78).
    expect(localStorage.getItem("mine.mainViewMode")).toBeNull();

    fireEvent.keyDown(window, { key: "Tab" });
    expect(await screen.findByTestId("grid")).toBeInTheDocument();
    expect(localStorage.getItem("mine.mainViewMode")).toBeNull();
  });

  it("leaves Tab native inside an editable target", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    fireEvent.keyDown(input, { key: "Tab" });
    input.remove();

    expect(screen.getByTestId("grid")).toBeInTheDocument();
    expect(screen.queryByTestId("graph-view")).not.toBeInTheDocument();
  });

  // SPEC_DEEP_AUDIT.md, Е6.14: the connections filter of an open element is
  // gone (07.10.2026); Tab there stays the system's focus traversal, and the
  // view does not flip underneath the element. Before, the key was swallowed.
  it("leaves Tab to the system while an element is open", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
    await waitFor(() => {
      expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element");
    });

    const notPrevented = fireEvent.keyDown(window, { key: "Tab" });

    expect(notPrevented).toBe(true);
    // The view must not flip underneath the open element.
    expect(screen.queryByTestId("graph-view")).not.toBeInTheDocument();
  });

  it("renders default chrome surfaces", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    const topSidebarSegment = document.querySelector("[data-app-top-sidebar-segment]") as HTMLElement;
    expect(topSidebarSegment.parentElement).toHaveAttribute("data-top-row-surface", "");
    // The backend paints every window with the chrome colour this page
    // reports; the page paints no window itself (SPEC_TABS.md, В25).
    await waitFor(() => {
      expect(commandMocks.reportWindowSurface).toHaveBeenCalledWith("#fafafa");
    });

    fireEvent.keyDown(window, { key: "А", code: "KeyF", metaKey: true, shiftKey: true });
    const input = screen.getByRole("textbox", { name: "Find or create collection" });
    fireEvent.change(input, { target: { value: "alp" } });
    // Over the table the field keeps the table's surface, a query too.
    expect(input.closest("[data-sidebar-top-search-surface]")).toHaveAttribute("data-top-row-surface", "sidebar");
    expect(input.closest("[data-sidebar-top-search-surface]")).not.toHaveClass("bg-accent");

    fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
    await waitFor(() => {
      expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element");
    });
  });

  it("answers a rebound search chord and no longer the old one (Ф11)", async () => {
    setCommandOverrides({ "find-collections": { key: "j", meta: true, shift: true } });
    try {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => {
        expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
      });

      const before = screen.queryByRole("textbox", { name: "Find or create collection" });
      const old = fireEvent.keyDown(window, { key: "F", code: "KeyF", metaKey: true, shiftKey: true });
      // The old chord is no longer claimed: the event is not prevented and
      // the collection filter does not take focus.
      expect(old).toBe(true);
      expect(document.activeElement).not.toBe(screen.queryByRole("textbox", { name: "Find or create collection" }) ?? before);

      const rebound = fireEvent.keyDown(window, { key: "J", code: "KeyJ", metaKey: true, shiftKey: true });
      expect(rebound).toBe(false);
      await waitFor(() => {
        expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Find or create collection" }));
      });
    } finally {
      setCommandOverrides({});
    }
  });

  it("answers Commands rebound after the window rendered (Б5.3, Ф11)", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    // Settings rebinds it while this window is on screen; the registry
    // changes without re-rendering anything here.
    setCommandOverrides({ "commands-overlay": { key: "y", meta: true } });
    try {
      const oldCommands = fireEvent.keyDown(window, { key: "/", code: "Slash", metaKey: true });
      expect(oldCommands).toBe(true);
      await act(async () => {
        await Promise.resolve();
      });
      expect(commandMocks.openSettingsWindow).not.toHaveBeenCalled();

      const commands = fireEvent.keyDown(window, { key: "y", code: "KeyY", metaKey: true });
      expect(commands).toBe(false);
      await waitFor(() => {
        expect(commandMocks.openSettingsWindow).toHaveBeenCalledExactlyOnceWith("shortcuts");
      });
    } finally {
      setCommandOverrides({});
    }
  });

  it("relabels the bottom bar the moment a command is rebound (Ф11)", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    const findEntry = () => document.querySelector("[data-bar-entry='find-elements']");
    const before = findEntry()?.textContent ?? "";

    act(() => setCommandOverrides({ "find-elements": { key: "g", meta: true } }));
    try {
      expect(findEntry()).toHaveTextContent(commandById("find-elements").combo);
      expect(findEntry()?.textContent).not.toBe(before);
    } finally {
      act(() => setCommandOverrides({}));
    }
    expect(findEntry()?.textContent).toBe(before);
  });

  // User's decision of 07.10.2026: the bar's first plate stands under the
  // sidebar row names, its right end on the chrome inset; the toggle does
  // not move when it hides the sidebar.
  it.each([false, true])("puts the bottom bar's left end under the sidebar names (collapsed: %s)", async (collapsed) => {
    sidebarResizeState.collapsed = collapsed;
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    const bar = document.querySelector("[data-bottom-action-bar]") as HTMLElement;
    expect(bar).toHaveClass("pl-[var(--sidebar-label-inset)]", "pr-[var(--chrome-edge-pad)]");
    expect(bar.className).not.toContain("px-[");
  });

  it("opens the settings window from the bottom action bar", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    const bottomBar = document.querySelector("[data-bottom-action-bar]") as HTMLElement;
    expect(bottomBar).toBeInTheDocument();
    fireEvent.click(within(bottomBar).getByRole("button", { name: /Settings/ }));
    expect(commandMocks.openSettingsWindow).toHaveBeenCalledTimes(1);
  });

  it("takes the motion level Settings sends, with the value it carries (SPEC_MOTION_LEVELS.md, НС4)", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    act(() => {
      window.dispatchEvent(
        new CustomEvent("settings-changed", {
          detail: { payload: { key: "mine.motion", value: "minimal" } },
        }),
      );
    });
    expect(localStorage.getItem("mine.motion")).toBe("minimal");
    expect(document.documentElement.getAttribute("data-motion")).toBe("minimal");
  });

  it("hides the bottom action bar via settings-changed without losing Settings access", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    expect(document.querySelector("[data-bottom-action-bar]")).toBeInTheDocument();
    const settings = screen.getByRole("button", { name: "Mine settings" });
    expect(settings.closest("header")).toBeInTheDocument();

    // The settings window writes localStorage and emits settings-changed;
    // the main window re-reads the key (test setup bridges Tauri events
    // onto window CustomEvents, detail carries the Tauri event envelope).
    localStorage.setItem("mine.bottomActionBarHidden", "true");
    act(() => {
      window.dispatchEvent(
        new CustomEvent("settings-changed", {
          detail: { payload: { key: "mine.bottomActionBarHidden" } },
        }),
      );
    });

    await waitFor(() => {
      expect(document.querySelector("[data-bottom-action-bar]")).not.toBeInTheDocument();
    });

    expect(screen.getByRole("button", { name: "Mine settings" })).toBe(settings);
    expect(settings.closest("[data-top-chrome-settings]")?.nextElementSibling).toBeNull();
    expect(document.querySelector("[data-main-view-mode-switcher]")).toBeInTheDocument();
    fireEvent.click(settings);
    expect(commandMocks.openSettingsWindow).toHaveBeenCalledExactlyOnceWith();
  });

  it("uses the secondary top bar for non-compact Detail chrome instead of body overlays", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    const settings = screen.getByRole("button", { name: "Mine settings" });

    fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
    await waitFor(() => {
      expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element");
    });
    expect(screen.getByRole("button", { name: "Mine settings" })).toBe(settings);
    expect(settings.closest("[data-top-chrome-settings]")?.nextElementSibling).toBeNull();

    // The All / Connected switch left every mode (03.10.2026): an open element
    // brings no collection filter anywhere.
    const linkModeControl = () => document.querySelector("[data-detail-link-mode-tabs]");
    const secondaryDetailMenu = document.querySelector(
      "[data-secondary-detail-top-menu]",
    ) as HTMLElement | null;
    const secondaryContentSegment = document.querySelector(
      "[data-main-secondary-top-bar-content-segment]",
    ) as HTMLElement | null;
    expect(screen.getByRole("dialog")).toHaveAttribute("data-detail-top-chrome-mode", "external");
    expect(linkModeControl()).toBeNull();
    expect(secondaryDetailMenu).toBeInTheDocument();
    expect(secondaryContentSegment).toBeInTheDocument();
    await waitFor(() => {
      expect(document.querySelector("header.chrome-row")).toHaveAttribute("data-top-row-surface", "");
      expect(secondaryDetailMenu).toHaveAttribute("data-entered", "true");
    });
    expect(document.querySelector("[data-secondary-sidebar-link-mode-bar]")).not.toBeInTheDocument();
    expect(within(secondaryDetailMenu!).getByText("alpha-element")).toBeInTheDocument();
    expect(document.querySelector("[data-sidebar-link-mode-bar]")).not.toBeInTheDocument();
    expect(document.querySelector('[data-detail-top-menu="classic"]')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(document.querySelector("header.chrome-row")).toHaveAttribute("data-top-row-surface", "");
    expect(secondaryDetailMenu).toHaveAttribute("data-entered", "false");
    expect(document.querySelectorAll("[data-main-secondary-main-layer]")[0]).toHaveAttribute(
      "data-entered",
      "true",
    );
    // The row's own content comes back: Grid and Graph, no count.
    expect(within(secondaryContentSegment!).getByRole("tablist", { name: "View mode" })).toBeInTheDocument();
  });

  // SPEC_MOTION_LEVELS.md, В1, Р3: the top rows fade by the level, and the
  // closed full page is held for the fade's time, Отклик's leaving: Full and
  // Minimal 100 ms (Full was 190 ms, РД7), Off and a key not at all; a key's
  // open and close land the rows at once.
  describe("the top rows of the full page by the motion level", () => {
    const detailMenu = () => document.querySelector("[data-secondary-detail-top-menu]");
    /** The row that holds the place's name and the open element's menu. */
    const topRow = () => {
      let row = detailMenu()?.parentElement ?? null;
      while (row && !row.querySelector("[data-top-row-fade]")) row = row.parentElement;
      return row;
    };
    async function openElement() {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
      fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
      await waitFor(() => expect(detailMenu()).toHaveAttribute("data-entered", "true"));
    }
    const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

    it("holds the closed page for 100 ms in Full, the rows' fade out", async () => {
      await openElement();
      // The hold counts from the press, the page's own timer; the closing's
      // render after it takes its own time, longer on a busy machine. The
      // page's clock is faked from the press on, so the test counts the
      // hold as the page does.
      vi.useFakeTimers();
      try {
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
        expect(detailMenu()).toHaveAttribute("data-entered", "false");
        await act(async () => {
          await vi.advanceTimersByTimeAsync(MOTION_EXIT_MS - 1);
        });
        expect(detailMenu()).not.toBeNull();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(detailMenu()).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it("holds the closed page for 100 ms in Minimal", async () => {
      setMotionLevel("minimal");
      await openElement();
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(detailMenu()).toHaveAttribute("data-entered", "false");
      await wait(MOTION_EXIT_MS + 20);
      expect(detailMenu()).toBeNull();
    });

    it("holds nothing in Off", async () => {
      setMotionLevel("off");
      await openElement();
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(detailMenu()).toBeNull();
    });

    it.each(["full", "minimal", "off"] as const)("closes by Escape at once at %s, the rows marked as a key's", async (level) => {
      setMotionLevel(level);
      await openElement();
      const row = topRow();
      expect(row).not.toBeNull();
      expect(row).not.toHaveAttribute("data-motion-key");
      fireEvent.click(screen.getByRole("button", { name: "Escape detail" }));
      expect(detailMenu()).toBeNull();
      expect(row).toHaveAttribute("data-motion-key");
      // The mark goes once the rows stand: the pointer's motions there keep
      // the level.
      await waitFor(() => expect(row).not.toHaveAttribute("data-motion-key"));
    });

    it("brings the rows at once when a key opened the element", async () => {
      const removeInput = installMotionInput();
      try {
        render(
          <MemoryRouter initialEntries={["/"]}>
            <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
          </MemoryRouter>,
        );
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        fireEvent.keyDown(window, { key: "Enter" });
        fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
        await waitFor(() => expect(detailMenu()).toHaveAttribute("data-entered", "true"));
        expect(topRow()).toHaveAttribute("data-motion-key");
        await waitFor(() => expect(topRow()).not.toHaveAttribute("data-motion-key"));
      } finally {
        removeInput();
      }
    });
  });

  // SPEC_ELEMENT_PEEK.md, О5, О11 (user's decision of 05.11.2026): what changes
  // the collection or the view under the element's window makes it fade down
  // over the new place, and only that.
  describe("the element's window over a change of collection or view", () => {
    /** The window's exit by a change of collection or view, as the page asks
     *  it: jsdom has no animations of its own. */
    function openWindow() {
      const animate = vi.fn(() => ({ onfinish: null, cancel: vi.fn() }));
      Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
      setElementView("peek");
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      return animate;
    }
    const isSwitching = () => document.querySelector("[data-element-peek-switching]") !== null;

    async function openElement() {
      await waitFor(() => {
        expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
      });
      fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
      // Past its preparation: one closed before that never showed.
      await waitFor(() => {
        const shown = document.querySelector("[data-element-peek]");
        expect(shown).not.toBeNull();
        expect(shown).not.toHaveAttribute("data-element-peek-preparing");
      });
    }

    afterEach(() => {
      delete (HTMLElement.prototype as { animate?: unknown }).animate;
      localStorage.removeItem(ELEMENT_VIEW_STORAGE_KEY);
      reloadElementView();
      // The page's last input is a module's: a key of one case is no key of
      // the next (SPEC_MOTION_LEVELS.md, ОУ1).
      recordPeekInput({ kind: "pointer", at: Number.NEGATIVE_INFINITY, feedElementSlug: null, onGraph: false });
    });

    it("fades down when a sidebar row takes the feed to another collection", async () => {
      openWindow();
      await openElement();
      // A press of the pointer: the page hears it before the click.
      const row = screen.getByRole("link", { name: "alpha" });
      fireEvent.pointerDown(row);
      fireEvent.click(row);
      await waitFor(() => {
        expect(commandMocks.listGridElements).toHaveBeenLastCalledWith("alpha", 0, 200, "newest");
      });
      await waitFor(() => expect(isSwitching()).toBe(true));
    });

    it("goes with no fade on the collections' shortcut, once the new place stands (SPEC_MOTION_LEVELS.md, ОУ1)", async () => {
      const animate = openWindow();
      await openElement();
      animate.mockClear();
      fireEvent.keyDown(window, { key: "ArrowDown", metaKey: true, altKey: true });
      await waitFor(() => {
        expect(commandMocks.listGridElements).toHaveBeenLastCalledWith("alpha", 0, 200, "newest");
      });
      await waitFor(() => expect(document.querySelector("[data-element-peek]")).toBeNull());
      expect(animate).not.toHaveBeenCalled();
    });

    it("fades down when the view changes in the top row during a closing by its ×", async () => {
      openWindow();
      await openElement();
      const surface = document.querySelector<HTMLElement>("[data-element-peek-surface]")!;
      fireEvent.click(within(surface).getByRole("button", { name: "Close" }));
      await waitFor(() => {
        expect(document.querySelector("[data-element-peek-closing]")).not.toBeNull();
      });
      expect(isSwitching()).toBe(false);
      const viewSwitcher = document.querySelector("[data-main-view-mode-switcher]") as HTMLElement;
      fireEvent.click(within(viewSwitcher).getByRole("tab", { name: "Graph" }));
      expect(await screen.findByTestId("graph-view")).toBeInTheDocument();
      await waitFor(() => expect(isSwitching()).toBe(true));
    });

    it("keeps the landing on the sidebar's row of the place the feed stands on", async () => {
      const animate = openWindow();
      await openElement();
      fireEvent.click(screen.getByRole("button", { name: "The row of the current place" }));
      await waitFor(() => {
        expect(document.querySelector("[data-element-peek-closing]")).not.toBeNull();
      });
      expect(isSwitching()).toBe(false);
      expect(animate).not.toHaveBeenCalled();
    });

    it("keeps the landing on its ×", async () => {
      const animate = openWindow();
      await openElement();
      const surface = document.querySelector<HTMLElement>("[data-element-peek-surface]")!;
      fireEvent.click(within(surface).getByRole("button", { name: "Close" }));
      await waitFor(() => {
        expect(document.querySelector("[data-element-peek-closing]")).not.toBeNull();
      });
      expect(isSwitching()).toBe(false);
      expect(animate).not.toHaveBeenCalled();
    });
  });

  // SPEC_ELEMENT_PEEK.md, О1, О9, О16 (user's decision of 30.10.2026): the open
  // element's buttons choose «Open elements in», stored as the settings window stores it,
  // and the element follows it at once.
  it("switches the open element between full page and its window by choosing «Open elements in»", async () => {
    reloadElementView();
    try {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => {
        expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
      });
      expect(getElementView()).toBe("full");

      fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
      await waitFor(() => {
        expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element");
      });
      // Full page by «Open elements in»: the right part holds the window, so the way
      // to it stands between the menu and the close.
      const fullPage = document.querySelector<HTMLElement>("[data-secondary-detail-top-menu]")!;
      const collapse = within(fullPage).getByRole("button", { name: "Open in peek" });
      expect(within(fullPage).getAllByRole("button").map((button) => button.getAttribute("aria-label")))
        .toEqual(["Element actions", "Open in peek", "Close"]);

      fireEvent.click(collapse);
      expect(localStorage.getItem(ELEMENT_VIEW_STORAGE_KEY)).toBe("peek");
      expect(getElementView()).toBe("peek");
      // The element's window prepares while the full page still shows, then
      // takes the element from it; the top row is then as with no element (О17).
      const window = document.querySelector<HTMLElement>("[data-element-peek]");
      expect(window).not.toBeNull();
      expect(within(window!).getByTestId("detail-title")).toHaveTextContent("alpha-element");
      await waitFor(() => {
        expect(document.querySelector("[data-secondary-detail-top-menu]")).toBeNull();
      });

      fireEvent.click(within(window!).getByRole("button", { name: "Open as full page" }));
      expect(localStorage.getItem(ELEMENT_VIEW_STORAGE_KEY)).toBe("full");
      expect(getElementView()).toBe("full");
      await waitFor(() => {
        expect(document.querySelector("[data-secondary-detail-top-menu]")).not.toBeNull();
      });
    } finally {
      localStorage.removeItem(ELEMENT_VIEW_STORAGE_KEY);
      reloadElementView();
    }
  });

  describe("a sidebar thumbnail dragged to a collection (SPEC_FRONTEND.md, «Перетаскивание миниатюры»)", () => {
    /// The app's drag threshold, the feed element's.
    const DRAG_DISTANCE_PX = 8;
    /// dnd-kit drops a finished drag's document listeners, the click blocker
    /// among them, this long after the release.
    const DND_KIT_LISTENER_RELEASE_MS = 50;
    /// What the pointer's hit test finds (jsdom has no layout to ask).
    let nodesUnderPointer: Element[] = [];

    beforeEach(() => {
      // An element in alpha's strip that the feed does not hold.
      sidebarMockState.thumbnails = [{ tag: "alpha", slug: "gamma-element" }];
      nodesUnderPointer = [];
      Object.defineProperty(document, "elementsFromPoint", {
        configurable: true,
        value: () => nodesUnderPointer,
      });
    });

    afterEach(async () => {
      fireEvent.pointerUp(document, { isPrimary: true });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, DND_KIT_LISTENER_RELEASE_MS + 1));
      });
      Reflect.deleteProperty(document, "elementsFromPoint");
    });

    async function renderWithThumbnail(path = "/", feed = "__all__:2") {
      render(
        <MemoryRouter initialEntries={[path]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent(feed));
      return waitFor(() => {
        const thumbnail = document.querySelector('[data-sidebar-mock-thumbnail="gamma-element"]');
        expect(thumbnail).not.toBeNull();
        return thumbnail as HTMLElement;
      });
    }

    const sidebar = () => document.querySelector("[data-sidebar-mock]") as HTMLElement;

    function pickUp(thumbnail: HTMLElement) {
      fireEvent.pointerDown(thumbnail, { isPrimary: true, button: 0, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(document, { isPrimary: true, clientX: 10 + DRAG_DISTANCE_PX + 4, clientY: 10 });
    }

    function dropOn(tag: string) {
      nodesUnderPointer = [document.querySelector(`[data-sidebar-row-key="tag:${tag}"]`)!];
      fireEvent.pointerMove(document, { isPrimary: true, clientX: 40, clientY: 12 });
      fireEvent.pointerUp(document, { isPrimary: true, clientX: 40, clientY: 12 });
    }

    it("travels as the feed's element and connects it to the collection it is dropped on", async () => {
      const read = deferred<IndexedElement>();
      commandMocks.getElement.mockImplementation(async (slug: string) => (
        slug === "gamma-element" ? read.promise : indexedElement(1, slug, slug)
      ));
      const thumbnail = await renderWithThumbnail();

      pickUp(thumbnail);
      // The sidebar takes the drop from the first frame, before the element is read.
      expect(sidebar()).toHaveAttribute("data-sidebar-mock-drop-dragging", "true");
      expect(commandMocks.getElement).toHaveBeenCalledWith("gamma-element");
      expect(document.querySelector("[data-element-preview]")).toBeNull();

      await act(async () => {
        read.resolve(indexedElement(7, "gamma-element"));
        await read.promise;
      });
      await waitFor(() => expect(document.querySelector("[data-element-preview]")).not.toBeNull());

      dropOn("beta");
      await waitFor(() => expect(commandMocks.addTag).toHaveBeenCalledWith("gamma-element", "beta"));
      expect(sidebar()).toHaveAttribute("data-sidebar-mock-drop-dragging", "false");
    });

    it("changes nothing when dropped back on its own collection", async () => {
      const thumbnail = await renderWithThumbnail();

      pickUp(thumbnail);
      dropOn("alpha");

      expect(sidebar()).toHaveAttribute("data-sidebar-mock-drop-dragging", "false");
      await act(async () => {
        await Promise.resolve();
      });
      expect(commandMocks.addTag).not.toHaveBeenCalled();
    });

    it("keeps an element read that lands after its drag ended out of the next drag", async () => {
      sidebarMockState.thumbnails = [
        { tag: "alpha", slug: "gamma-element" },
        { tag: "beta", slug: "delta-element" },
      ];
      const read = deferred<IndexedElement>();
      commandMocks.getElement.mockImplementation(async (slug: string) => (
        slug === "gamma-element" ? read.promise : indexedElement(8, slug, slug)
      ));
      const gamma = await renderWithThumbnail();

      pickUp(gamma);
      fireEvent.pointerUp(document, { isPrimary: true, clientX: 22, clientY: 10 });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, DND_KIT_LISTENER_RELEASE_MS + 1));
      });
      pickUp(document.querySelector('[data-sidebar-mock-thumbnail="delta-element"]') as HTMLElement);
      await waitFor(() => {
        expect(document.querySelector("[data-element-preview]")).toHaveTextContent("delta-element");
      });

      await act(async () => {
        read.resolve(indexedElement(7, "gamma-element"));
        await read.promise;
      });

      expect(document.querySelector("[data-element-preview]")).toHaveTextContent("delta-element");
      expect(document.querySelector("[data-element-preview]")).not.toHaveTextContent("gamma-element");
    });

    /// SPEC_DRAG_ACTIONS.md, ДП11: for every action the drop does what stood
    /// in the caption as the button went up, and nothing else.
    describe("what the caption says, the drop does", () => {
      /// Away from the press and from everything that takes an element.
      const FAR = { clientX: 700, clientY: 500 };
      const caption = () => document.querySelector("[data-drag-caption][data-shown] [data-named]")?.textContent ?? null;
      const field = () => document.querySelector("[data-sidebar-search-drop]")!;
      const rowOf = (tag: string) => document.querySelector(`[data-sidebar-row-key="tag:${tag}"]`)!;
      const element = (extra: Record<string, unknown> = {}) => ({ type: "element", slug: "alpha-element", ...extra });

      async function carry(data: Record<string, unknown>, point: { clientX: number; clientY: number }, found?: () => Element) {
        sidebarMockState.thumbnails = [{ tag: "alpha", slug: "gamma-element", dragId: "dragged", data }];
        const node = await renderWithThumbnail();
        pickUp(node);
        await waitFor(() => expect(document.querySelector("[data-drag-view]")).not.toBeNull());
        nodesUnderPointer = found ? [found()] : [];
        fireEvent.pointerMove(document, { isPrimary: true, ...point });
      }
      async function letGo(point: { clientX: number; clientY: number }) {
        fireEvent.pointerUp(document, { isPrimary: true, ...point });
        // The element and the caption are gone before any answer.
        await act(async () => undefined);
        expect(document.querySelector("[data-drag-view]")).toBeNull();
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
      }
      const ran = () => ({
        connect: commandMocks.addTag.mock.calls.length + commandMocks.setElementsMembership.mock.calls.length,
        found: commandMocks.createUntitledChannel.mock.calls.length,
        window: commandMocks.openDroppedElements.mock.calls.length,
        created: commandMocks.createMediaAssetElement.mock.calls.length + commandMocks.extractTextSelection.mock.calls.length,
      });
      const NOTHING = { connect: 0, found: 0, window: 0, created: 0 };

      beforeEach(() => {
        commandMocks.createUntitledChannel.mockResolvedValue({ tag: "Untitled Collection" } as ChannelDto);
        commandMocks.extractTextSelection.mockResolvedValue(indexedElement(9, "from-text"));
      });

      it("Connect over a row, one element and a group", async () => {
        await carry(element({ dragSlugs: ["alpha-element", "beta-element"] }), FAR, () => rowOf("beta"));
        expect(caption()).toBe("Connect");
        await letGo(FAR);
        expect(commandMocks.setElementsMembership).toHaveBeenCalledWith(["alpha-element", "beta-element"], "beta", true);
        expect(ran()).toEqual({ ...NOTHING, connect: 1 });
        // The page says where they go, for whoever draws them (ДП25).
        expect(commandMocks.elementDropLands).toHaveBeenCalledTimes(1);
        expect(commandMocks.elementDropLands).toHaveBeenCalledWith({ x: 0, y: 0, width: 0, height: 0 });
      });

      const PICTURE = { type: "media_asset", asset: { source_slug: "alpha-element", media_ref: "a.png" }, imageSrc: "asset://a.png" };
      const TEXT = {
        type: "text_selection",
        sourceSlug: "alpha-element",
        selectedText: "Words",
        selectedMarkdown: "Words",
      };

      it("Create Element for a picture over a row", async () => {
        await carry(PICTURE, FAR, () => rowOf("beta"));
        expect(caption()).toBe("Create Element");
        await letGo(FAR);
        expect(commandMocks.createMediaAssetElement).toHaveBeenCalledWith({ source_slug: "alpha-element", media_ref: "a.png", target_tag: "beta" });
      });

      it("Create Element for a text over a row", async () => {
        await carry(TEXT, FAR, () => rowOf("beta"));
        expect(caption()).toBe("Create Element");
        await letGo(FAR);
        expect(ran()).toMatchObject({ created: 1, found: 0 });
      });

      it("New Collection for a picture over the field, and nothing for it over free place", async () => {
        await carry(PICTURE, FAR, field);
        expect(caption()).toBe("New Collection");
        nodesUnderPointer = [];
        fireEvent.pointerMove(document, { isPrimary: true, ...FAR, clientX: 710 });
        expect(caption()).toBeNull();
        await letGo(FAR);
        expect(ran()).toEqual(NOTHING);
      });

      it("a collection's row has no caption", async () => {
        await renderWithThumbnail();
        pickUp(document.querySelector('[data-sidebar-mock-row-handle="alpha"]') as HTMLElement);
        await waitFor(() => expect(document.querySelector("[data-sidebar-mock-row-preview]")).not.toBeNull());
        fireEvent.pointerMove(document, { isPrimary: true, ...FAR });
        expect(document.querySelector("[data-drag-view]")).toBeNull();
      });
    });

    describe("on the open collection's feed or graph (SPEC_FRONTEND.md, «Бросок миниатюры в открытую коллекцию»)", () => {
      /// Where the right part of the window stands; jsdom lays nothing out.
      const MAIN_RECT = { x: 300, y: 64, left: 300, top: 64, right: 1200, bottom: 800, width: 900, height: 736 };
      /// A point over the feed, away from every sidebar row.
      const OVER_FEED = { clientX: 600, clientY: 400 };

      const dropTarget = () => document.querySelector<HTMLElement>("[data-open-collection-drop]");

      /// The open collection's drop target, placed where the right part is.
      function placeDropTarget(tag: string): HTMLElement {
        const target = dropTarget();
        expect(target).toHaveAttribute("data-open-collection-drop", tag);
        Object.defineProperty(target!, "getBoundingClientRect", {
          configurable: true,
          value: () => ({ ...MAIN_RECT, toJSON: () => MAIN_RECT }),
        });
        return target!;
      }

      function moveOverFeed() {
        nodesUnderPointer = [];
        fireEvent.pointerMove(document, { isPrimary: true, ...OVER_FEED });
      }

      function dropOnFeed() {
        moveOverFeed();
        fireEvent.pointerUp(document, { isPrimary: true, ...OVER_FEED });
      }

      it("connects the element to the open collection and frames the right part while over it", async () => {
        const thumbnail = await renderWithThumbnail("/channel/beta", "beta:1");
        const target = placeDropTarget("beta");
        expect(target).not.toHaveClass("ring-2");

        pickUp(thumbnail);
        moveOverFeed();
        await waitFor(() => expect(target).toHaveAttribute("data-open-collection-drop-over", "true"));
        expect(target).toHaveClass("ring-2", "ring-ring", "ring-inset", "pointer-events-none");

        fireEvent.pointerUp(document, { isPrimary: true, ...OVER_FEED });
        await waitFor(() => expect(commandMocks.addTag).toHaveBeenCalledWith("gamma-element", "beta"));
        expect(commandMocks.addTag).toHaveBeenCalledTimes(1);
        expect(target).not.toHaveAttribute("data-open-collection-drop-over");
        expect(target).not.toHaveClass("ring-2");
      });

      it("changes nothing for an element already in the open collection", async () => {
        commandMocks.getElement.mockImplementation(async (slug: string) => ({
          ...indexedElement(7, slug),
          tags: ["beta"],
        }));
        const thumbnail = await renderWithThumbnail("/channel/beta", "beta:1");
        placeDropTarget("beta");

        pickUp(thumbnail);
        // The drag read the element, and its caption says it is there already.
        await waitFor(() => expect(document.querySelector("[data-element-preview]")).not.toBeNull());
        moveOverFeed();
        await waitFor(() => expect(document.querySelector("[data-drag-caption][data-shown] [data-named]")).toHaveTextContent("Connected"));
        dropOnFeed();

        await act(async () => {
          await Promise.resolve();
        });
        expect(commandMocks.addTag).not.toHaveBeenCalled();
      });

      it("changes nothing for a thumbnail from the open collection's own row", async () => {
        sidebarMockState.thumbnails = [{ tag: "beta", slug: "gamma-element" }];
        const thumbnail = await renderWithThumbnail("/channel/beta", "beta:1");
        placeDropTarget("beta");

        pickUp(thumbnail);
        const readsAtPickUp = commandMocks.getElement.mock.calls.length;
        dropOnFeed();

        await act(async () => {
          await Promise.resolve();
        });
        expect(commandMocks.getElement).toHaveBeenCalledTimes(readsAtPickUp);
        expect(commandMocks.addTag).not.toHaveBeenCalled();
      });

      it("takes no other drag", async () => {
        // A feed element's drag: its id is its slug, not a thumbnail's.
        sidebarMockState.thumbnails = [{ tag: "alpha", slug: "gamma-element", dragId: "gamma-element" }];
        const node = await renderWithThumbnail("/channel/beta", "beta:1");
        const target = placeDropTarget("beta");

        pickUp(node);
        dropOnFeed();

        await act(async () => {
          await Promise.resolve();
        });
        expect(target).not.toHaveAttribute("data-open-collection-drop-over");
        expect(commandMocks.addTag).not.toHaveBeenCalled();
      });

      it("is no target on Everything, in an author's feed or under an open element", async () => {
        const { unmount } = render(
          <MemoryRouter initialEntries={["/"]}>
            <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
          </MemoryRouter>,
        );
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        expect(dropTarget()).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
        await screen.findByRole("dialog", { name: "alpha-element.md" });
        fireEvent.click(screen.getByRole("button", { name: "Open author feed" }));
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("author @kotecinho:"));
        expect(dropTarget()).toBeNull();
        unmount();

        render(
          <MemoryRouter initialEntries={["/channel/beta"]}>
            <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
          </MemoryRouter>,
        );
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("beta:1"));
        expect(dropTarget()).not.toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Open beta-element" }));
        await screen.findByRole("dialog", { name: "beta-element.md" });
        expect(dropTarget()).toBeNull();
      });
    });
  });

  describe("the top rows (DESIGN_SYSTEM.md, «Верхние ряды»)", () => {

    it("folds the row over the feed into the second row; no row heads the table", async () => {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));

      const header = document.querySelector("header.chrome-row") as HTMLElement;
      expect(header.querySelector("[data-main-secondary-top-bar-content-segment]")).not.toBeNull();
      expect(document.querySelector("[data-main-secondary-top-bar-sidebar-segment]")).toBeNull();
      // No row of its own between the second row and the body, over the feed
      // or over the table.
      expect(document.querySelectorAll("[data-main-secondary-top-bar]")).toHaveLength(0);
      expect(header).toHaveAttribute("data-chrome-separator", "bottom");
      expect(document.querySelector("[data-bottom-action-bar]")).toHaveAttribute("data-chrome-separator", "top");
      // No count of collections; the command that adds one stands at the
      // filter's right.
      expect(document.querySelector("[data-main-secondary-collection-count]")).toBeNull();
      const filterActions = document.querySelector("[data-sidebar-top-search-actions]") as HTMLElement;
      expect(within(filterActions).getByRole("button", { name: "New Collection" })).toHaveAttribute(
        "data-sidebar-new-collection",
        "",
      );
      // No count of elements and no View: prefix; Grid and Graph at the right.
      expect(header).not.toHaveTextContent("elements");
      expect(header).not.toHaveTextContent("View:");
      expect(within(header).getByRole("tablist", { name: "View mode" })).toBeInTheDocument();
    });

    // One name in the row (DESIGN_SYSTEM.md, «Одно название в ряду»; user's
    // decision of 11.11.2026). Beside the open sidebar the row reads as a path,
    // the segment's line parting space and place; with the sidebar collapsed
    // the row names one place and nothing stands before it. The space
    // switcher's own padding is VaultSwitcher.test.tsx's to check.
    describe("one name in the row (11.11.2026)", () => {
      const header = () => document.querySelector("header.chrome-row") as HTMLElement;
      const segment = () => document.querySelector<HTMLElement>("[data-app-top-sidebar-segment]");
      const slot = () => document.querySelector<HTMLElement>("[data-top-collection-switcher-slot]");
      const contentSegment = () =>
        document.querySelector("[data-main-secondary-top-bar-content-segment]") as HTMLElement;
      const detailLayer = () => document.querySelector<HTMLElement>("[data-secondary-detail-top-menu]");
      const pathLines = () => header().querySelectorAll('[data-top-row-line="sidebar-edge"]');
      const renderAt = async (collapsed: boolean, path = "/", grid = "__all__:2") => {
        sidebarResizeState.width = collapsed ? 0 : 300;
        sidebarResizeState.collapsed = collapsed;
        const view = render(
          <MemoryRouter initialEntries={[path]}>
            <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
          </MemoryRouter>,
        );
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent(grid));
        return view;
      };
      /** The place's name stands in the row's flow, shown and answering. */
      const expectPlaceShown = (name: string) => {
        const place = topPlace(name);
        const placeSlot = slot() as HTMLElement;
        expect(placeSlot).toHaveAttribute("data-entered", "true");
        expect(placeSlot).not.toHaveAttribute("inert");
        expect(placeSlot).not.toHaveAttribute("aria-hidden");
        expect(placeSlot).not.toHaveClass("absolute");
        return place;
      };
      /** The place's name is away: faded out, out of the row's flow, inert. */
      const expectPlaceAway = () => {
        const placeSlot = slot() as HTMLElement;
        expect(placeSlot).toHaveAttribute("data-entered", "false");
        expect(placeSlot).toHaveAttribute("inert");
        expect(placeSlot).toHaveAttribute("aria-hidden", "true");
        expect(placeSlot).toHaveClass("absolute");
      };
      /** No space switcher, no collections' filter and no line in the row. */
      const expectNoSegmentInRow = () => {
        const box = segment() as HTMLElement;
        // The box stays at the sidebar's width, 0 collapsed, so an opening
        // moves it in from none; it holds nothing and draws no line.
        expect(box).toBeEmptyDOMElement();
        expect(box.querySelector("[data-top-row-line]")).toBeNull();
        expect(box).toHaveStyle({ width: "var(--sidebar-width)" });
        expect(box).toHaveAttribute("inert");
        expect(header().querySelector("[data-vault-switcher]")).toBeNull();
        expect(screen.queryByRole("textbox", { name: "Find or create collection" })).toBeNull();
        expect(screen.queryByRole("button", { name: "New Collection" })).toBeNull();
      };

      afterEach(() => {
        delete (HTMLElement.prototype as { animate?: unknown }).animate;
        localStorage.removeItem(ELEMENT_VIEW_STORAGE_KEY);
        reloadElementView();
      });

      it("beside the open sidebar: the space's segment, its line, then the place's name", async () => {
        await renderAt(false);
        const box = segment() as HTMLElement;
        expect(box.querySelector(':scope > [data-top-row-line="sidebar-edge"]')).toBeInTheDocument();
        expect(box).not.toHaveAttribute("inert");
        expect(box).toHaveStyle({ width: "var(--sidebar-width)" });
        expect(within(box).getByRole("button", { name: "vault" })).toHaveAttribute("data-vault-switcher-surface", "topChrome");
        expect(within(box).getByRole("textbox", { name: "Find or create collection" })).toBeInTheDocument();
        // The segment's line is the only one: nothing after it draws another.
        const place = expectPlaceShown("Everything");
        const rowAfter = box.nextElementSibling as HTMLElement;
        expect(rowAfter.firstElementChild).toBe(slot());
        expect(rowAfter).not.toHaveClass("border-l");
        // 8 px from the line, the row going on after it.
        expect(place).toHaveClass("pl-[var(--top-collection-pad-x)]", "pr-0");
        expect(contentSegment().previousElementSibling).toBe(slot());
        expect(contentSegment()).not.toHaveClass("border-l");
        expect(pathLines()).toHaveLength(1);
      });

      it("with the sidebar collapsed: the place's name alone, first in the row, no space switcher and no line", async () => {
        await renderAt(true);
        expectNoSegmentInRow();
        const place = expectPlaceShown("Everything");
        // First in the row: the empty box takes no room before it.
        expect((segment() as HTMLElement).nextElementSibling?.firstElementChild).toBe(slot());
        // From the window's edge the one inset, as from the segment's line.
        expect(place).toHaveClass("pl-[var(--top-collection-pad-x)]", "pr-0");
        expect(place).not.toHaveClass("px-3");
        expect(pathLines()).toHaveLength(0);
        // Grid / Graph and Display stand at the right as before.
        expect(within(header()).getByRole("tablist", { name: "View mode" })).toBeInTheDocument();
        expect(within(header()).getByRole("button", { name: "Display options" })).toBeInTheDocument();
      });

      for (const collapsed of [false, true]) {
        const mode = collapsed ? "collapsed" : "open";

        it(`names an author's feed by the author, the sidebar ${mode} (SPEC_ELEMENT_ASSOCIATIONS.md)`, async () => {
          await renderAt(collapsed, "/author/%40kotecinho", "author @kotecinho");
          expect(expectPlaceShown("@kotecinho").querySelector("[data-top-place-plain]")).not.toBeNull();
          if (collapsed) {
            expectNoSegmentInRow();
            expect(pathLines()).toHaveLength(0);
          } else {
            expect(within(segment() as HTMLElement).getByRole("button", { name: "vault" })).toBeInTheDocument();
            expect(pathLines()).toHaveLength(1);
          }
        });

        it(`gives the full page's element name the place's room, no line before it, the sidebar ${mode}; the place back once the name has left`, async () => {
          await renderAt(collapsed);
          const placeClass = topPlace("Everything").className;

          fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
          await waitFor(() => expect(detailLayer()).toHaveAttribute("data-entered", "true"));
          expectPlaceAway();
          const name = document.querySelector("[data-secondary-detail-element-name]") as HTMLElement;
          expect(name).toHaveTextContent("alpha-element");
          expect(contentSegment().contains(name)).toBe(true);
          expect(contentSegment()).not.toHaveAttribute("data-path-element-line");
          expect(contentSegment()).not.toHaveClass("border-l", "ml-[var(--top-collection-pad-x)]");
          // The name's pill on the place's own padding from the window's edge
          // or the segment's line.
          expect(detailLayer()).toHaveClass("pl-[var(--top-collection-pad-x)]");
          expect(detailLayer()).not.toHaveClass("border-l");
          expect(within(detailLayer() as HTMLElement).getByRole("button", { name: "Close" })).toBeInTheDocument();
          if (collapsed) expectNoSegmentInRow();
          expect(pathLines()).toHaveLength(collapsed ? 0 : 1);

          fireEvent.click(within(detailLayer() as HTMLElement).getByRole("button", { name: "Close" }));
          await waitFor(() => expect(detailLayer()).toBeNull());
          expect(expectPlaceShown("Everything").className).toBe(placeClass);
          expect(pathLines()).toHaveLength(collapsed ? 0 : 1);
        });

        it(`under the element's window, the sidebar ${mode}: ${collapsed ? "neither name in the row, the place gone as the window opens and back as it begins to close" : "the row as with no element"} (SPEC_ELEMENT_PEEK.md, О5)`, async () => {
          Object.defineProperty(HTMLElement.prototype, "animate", {
            configurable: true,
            value: vi.fn(() => ({ onfinish: null, cancel: vi.fn() })),
          });
          setElementView("peek");
          await renderAt(collapsed);
          expectPlaceShown("Everything");

          fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
          await waitFor(() => {
            const shown = document.querySelector("[data-element-peek]");
            expect(shown).not.toBeNull();
            expect(shown).not.toHaveAttribute("data-element-peek-preparing");
          });
          // The element's name stands in the window's header, not in the row;
          // Grid / Graph and Display stay where they stand.
          expect(detailLayer()).toBeNull();
          expect(within(header()).getByRole("tablist", { name: "View mode" })).toBeInTheDocument();
          expect(within(header()).getByRole("button", { name: "Display options" })).toBeInTheDocument();
          if (!collapsed) {
            await act(async () => {
              await new Promise((resolve) => requestAnimationFrame(resolve));
            });
            expectPlaceShown("Everything");
            expect(pathLines()).toHaveLength(1);
            return;
          }
          await waitFor(expectPlaceAway);
          expectNoSegmentInRow();
          expect(pathLines()).toHaveLength(0);

          const surface = document.querySelector<HTMLElement>("[data-element-peek-surface]")!;
          fireEvent.click(within(surface).getByRole("button", { name: "Close" }));
          // Back with the start of the closing, the window still on its way out.
          expect(document.querySelector("[data-element-peek-closing]")).not.toBeNull();
          expectPlaceShown("Everything");
        });
      }

      it("renames the collection with a click on its name first in the row, the sidebar collapsed", async () => {
        await renderAt(true, "/channel/alpha", "alpha:1");
        const name = expectPlaceShown("alpha").querySelector("[data-top-collection-name]") as HTMLElement;
        expect(name).toHaveClass("cursor-text", "hover:text-foreground");
        fireEvent.click(name);
        const field = await screen.findByRole("textbox", { name: "Rename collection" });
        expect(field).toHaveFocus();
        expect(header()).toContainElement(field);
        fireEvent.change(field, { target: { value: "Alpha two" } });
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() => expect(commandMocks.renameChannel).toHaveBeenCalledWith("alpha", "Alpha two"));
        await waitFor(() => expect(screen.queryByRole("textbox", { name: "Rename collection" })).toBeNull());
      });

      it("renames the open element with a click on its name taking the row, the sidebar collapsed", async () => {
        commandMocks.renameElementFile.mockResolvedValue({ old_slug: "alpha-element", new_slug: "gamma-element" });
        await renderAt(true);
        fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
        await waitFor(() => expect(detailLayer()).toHaveAttribute("data-entered", "true"));
        fireEvent.click(document.querySelector("[data-secondary-detail-element-name]") as HTMLElement);
        const field = await screen.findByRole("textbox", { name: "Rename file" });
        expect(field).toHaveFocus();
        expect(detailLayer()).toContainElement(field);
        fireEvent.change(field, { target: { value: "gamma-element" } });
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() => expect(commandMocks.renameElementFile).toHaveBeenCalledWith("alpha-element", "gamma-element"));
      });
    });
  });

  // The segment over the sidebar leaves and comes back with it, its width
  // moving by the panel's own motion over the same 200 ms (DESIGN_SYSTEM.md,
  // «Движение верхних рядов»; SPEC_NARROW_WINDOW.md, У1, У7, У10).
  describe("the sidebar's segment in the top row while the sidebar's width moves", () => {
    const segment = () => document.querySelector<HTMLElement>("[data-app-top-sidebar-segment]") as HTMLElement;
    const renderFeed = async () => {
      const view = render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
      return view;
    };

    it("moves its width only while the sidebar collapses or opens; the second row stands in the feed's half and goes with it", async () => {
      sidebarResizeState.widthAnimating = true;
      const { rerender } = await renderFeed();
      const shell = document.querySelector("[data-chrome-shell]");
      // One row until the row is measured to cut something.
      expect(shell).toHaveAttribute("data-top-row", "one");
      expect(segment()).toHaveStyle({ transition: SIDEBAR_WIDTH_TRANSITION, width: "var(--sidebar-width)" });
      expect(segment()).not.toHaveClass("ease-out");
      // Opening: the row is there at once and answers.
      expect(within(segment()).getByRole("button", { name: "vault" })).toBeInTheDocument();
      expect(segment()).not.toHaveAttribute("inert");
      expect(document.querySelector("main")).toHaveAttribute("data-below-top-row", "");
      expect(shell?.querySelector("header [data-top-row-bar]")).not.toBeNull();
      // The second row is placed in the row's half over the feed, which starts
      // where the feed does (SPEC_NARROW_WINDOW.md, У10).
      expect(shell?.querySelector("[data-top-row-bar]")?.parentElement).toHaveAttribute("data-top-row-surface", "");

      // A window's resize squeezes it at once (SPEC_NARROW_WINDOW.md, У1).
      sidebarResizeState.widthAnimating = false;
      rerender(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      expect(segment()).toHaveStyle({ transition: "none" });
    });

    it("keeps the row over a collapsing sidebar for the motion, inert, its line going with it; then nothing", async () => {
      sidebarResizeState.collapsed = true;
      sidebarResizeState.width = 0;
      sidebarResizeState.widthAnimating = true;
      const { rerender } = await renderFeed();
      expect(segment().querySelector(':scope > [data-top-row-line="sidebar-edge"]')).toBeInTheDocument();
      expect(segment()).toHaveAttribute("inert");
      expect(segment()).toHaveStyle({ transition: SIDEBAR_WIDTH_TRANSITION, width: "var(--sidebar-width)" });
      // The row as it was open, its width going to none: no collapsed form.
      expect(within(segment()).getByRole("button", { name: "vault" })).toBeInTheDocument();
      expect(within(segment()).getByRole("textbox", { name: "Find or create collection" })).toBeInTheDocument();
      // The place's name starts the rest of the row, as it will once alone.
      expect(segment().nextElementSibling?.firstElementChild).toBe(
        document.querySelector("[data-top-collection-switcher-slot]"),
      );

      sidebarResizeState.widthAnimating = false;
      rerender(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      expect(segment()).toBeEmptyDOMElement();
      expect(segment().querySelector("[data-top-row-line]")).toBeNull();
      expect(document.querySelector("header [data-vault-switcher]")).toBeNull();
      expect(topPlace("Everything")).toBeInTheDocument();
    });
  });

  it("opens the search overlay from the bottom action without refetching the grid", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    const gridCallsBeforeSearchToggle = commandMocks.listGridElements.mock.calls.length;
    const searchButton = screen.getByRole("button", { name: /Find elements/ });

    fireEvent.click(searchButton);
    expect(searchButton).not.toHaveAttribute("data-action-selected");
    expect(document.querySelector("[data-search-overlay]")).not.toBeNull();
    expect(screen.getByRole("combobox")).toHaveFocus();
    // Opening with an empty query issues exactly one recent-mode request
    // (limit 20, no query) and leaves the grid itself alone.
    await waitFor(() => {
      expect(commandMocks.listGridElements).toHaveBeenCalledTimes(
        gridCallsBeforeSearchToggle + 1,
      );
      expect(commandMocks.listGridElements).toHaveBeenLastCalledWith(
        undefined,
        0,
        20,
      );
    });
    expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
  });

  it("takes the feed keyboard away while the search overlay is open (Г4.2)", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
    expect(screen.getByTestId("grid-keyboard-disabled")).toHaveTextContent("false");

    fireEvent(window, new CustomEvent("surface-search-shortcut", { detail: { payload: "main" } }));
    expect(document.querySelector("[data-search-overlay]")).not.toBeNull();
    expect(screen.getByTestId("grid-keyboard-disabled")).toHaveTextContent("true");

    fireEvent(window, new CustomEvent("surface-search-shortcut", { detail: { payload: "main" } }));
    await waitFor(() => expect(document.querySelector("[data-search-overlay]")).toBeNull());
    expect(screen.getByTestId("grid-keyboard-disabled")).toHaveTextContent("false");
  });

  it("toggles the search overlay with the native main accelerator event", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    fireEvent(
      window,
      new CustomEvent("surface-search-shortcut", {
        detail: { payload: "main" },
      }),
    );
    expect(document.querySelector("[data-search-overlay]")).not.toBeNull();

    fireEvent(
      window,
      new CustomEvent("surface-search-shortcut", {
        detail: { payload: "main" },
      }),
    );
    await waitFor(() => {
      expect(document.querySelector("[data-search-overlay]")).toBeNull();
    });
  });

  it("opens the search overlay over an open element, from the menu and the keyboard (07.10.2026)", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
    fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
    await waitFor(() => expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element"));

    // Focus inside the open element: the element is a surface, not an overlay.
    const insideNode = screen.getByRole("button", { name: "Delete detail" });
    insideNode.focus();
    fireEvent(window, new CustomEvent("surface-search-shortcut", { detail: { payload: "main" } }));
    expect(document.querySelector("[data-search-overlay]")).not.toBeNull();
    expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element");

    fireEvent(window, new CustomEvent("surface-search-shortcut", { detail: { payload: "main" } }));
    await waitFor(() => expect(document.querySelector("[data-search-overlay]")).toBeNull());

    const stillInsideNode = screen.getByRole("button", { name: "Delete detail" });
    stillInsideNode.focus();
    fireEvent.keyDown(stillInsideNode, { key: "f", code: "KeyF", metaKey: true });
    expect(document.querySelector("[data-search-overlay]")).not.toBeNull();
  });

  it("opens the search from the note's text and keeps the element open (SPEC_EDITING.md, Л12)", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
    fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
    await waitFor(() => expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element"));

    // ⌘F from the text is the page's search: the page hands the text only
    // ⌘[ ⌘] ⌘K ⌘L (ЛВ5), and the editor takes no ⌘F of its own.
    const text = screen.getByRole("textbox", { name: "Text of the note" });
    text.focus();
    fireEvent.keyDown(text, { key: "f", code: "KeyF", metaKey: true });
    expect(document.querySelector("[data-search-overlay]")).not.toBeNull();
    expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element");
  });

  it("uses the native sidebar shortcut in Tauri and the keydown fallback in browsers", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    // The menu, the swipe and the tab bar's button toggle the window's
    // sidebar in the backend; the old page events toggle nothing (В56).
    for (const retired of ["sidebar-toggle-shortcut", "sidebar-swipe"]) {
      fireEvent(window, new CustomEvent(retired, { detail: { payload: "left" } }));
    }
    expect(sidebarResizeState.toggleCollapsed).not.toHaveBeenCalled();

    vi.mocked(isTauri).mockReturnValue(true);
    fireEvent.keyDown(window, {
      key: "ы",
      code: "KeyS",
      metaKey: true,
      ctrlKey: true,
    });
    expect(sidebarResizeState.toggleCollapsed).not.toHaveBeenCalled();

    vi.mocked(isTauri).mockReturnValue(false);
    fireEvent.keyDown(window, {
      key: "ы",
      code: "KeyS",
      metaKey: true,
      ctrlKey: true,
    });
    expect(sidebarResizeState.toggleCollapsed).toHaveBeenCalledTimes(1);
  });

  it("opens a search result in Detail and closes the overlay", async () => {
    const matched = {
      ...element(7, "found-element"),
      title: "Found element",
      search_match: {
        field: "body" as const,
        kind: "exact" as const,
        excerpt: "…text around the match…",
        ranges: [{ start: 17, end: 22 }],
        score: 100,
        explanation: null,
      },
    };
    const gridElements = [element(1, "alpha-element"), element(2, "beta-element")];
    commandMocks.listGridElements.mockImplementation(async (tag, _offset, _limit, query) => {
      // The feed's order is not a search text.
      if (query && query !== "newest" && query !== "oldest") {
        expect(tag).toBeUndefined();
        return gridSnapshot([matched]);
      }
      return gridSnapshot(gridElements, 2);
    });
    commandMocks.getElement.mockImplementation(async (slug: string) =>
      indexedElement(7, slug, "Found element"),
    );

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    fireEvent(
      window,
      new CustomEvent("surface-search-shortcut", { detail: { payload: "main" } }),
    );
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "match" } });

    const option = await screen.findByRole("option", {}, { timeout: 2000 });
    expect(option.querySelector("mark")).not.toBeNull();

    fireEvent.click(option);
    await waitFor(() => {
      expect(screen.getByTestId("detail-title")).toHaveTextContent("Found element");
    });
    expect(document.querySelector("[data-search-overlay]")).toBeNull();
    // The grid dataset stayed untouched by the overlay search.
    expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
  });

  it("opens sidebar search with Shift-Command-F without touching grid query", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    const gridCallsBeforeSearch = commandMocks.listGridElements.mock.calls.length;

    fireEvent.keyDown(window, { key: "А", code: "KeyF", metaKey: true, shiftKey: true });
    const input = screen.getByRole("textbox", { name: "Find or create collection" });
    await waitFor(() => {
      expect(input).toHaveFocus();
    });
    const searchSurface = input.closest("[data-sidebar-top-search-surface]") as HTMLElement;
    // Empty, the field is chrome like the rest of the row (05.10.2026).
    expect(searchSurface).toHaveAttribute("data-top-row-surface", "");
    // No hover answer: the placeholder stays muted.
    expect(input.className).not.toMatch(/hover:placeholder:text-foreground/);
    expect(input).toHaveClass("font-mono");
    expect(input).toHaveClass("text-sm");
    expect(input).toHaveClass("text-muted-foreground");
    expect(input).not.toHaveClass("text-base");
    expect(input).toHaveAttribute("autocomplete", "off");
    expect(input).toHaveAttribute("autocorrect", "off");
    expect(input).toHaveAttribute("autocapitalize", "none");
    expect(input).toHaveAttribute("spellcheck", "false");
    expect(screen.queryByRole("button", { name: "Clear collection search" })).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: "alp" } });

    // A query leaves the field on the table's surface.
    expect(searchSurface).toHaveAttribute("data-top-row-surface", "sidebar");
    expect(searchSurface).not.toHaveClass("bg-accent");
    const clearSearch = screen.getByRole("button", { name: "Clear collection search" });
    expect(clearSearch).toHaveAttribute("data-chrome-control");
    expect(clearSearch.querySelector("[data-chrome-plate]")).not.toBeNull();
    // A chrome icon button like its neighbours (05.10.2026): the 13px glyph
    // and the plate on hover come from the chrome-icon size.
    expect(clearSearch).toHaveAttribute("data-size", "chrome-icon");
    expect(clearSearch.querySelector("[data-chrome-plate]")).toHaveClass("group-hover/chrome:state-active");
    fireEvent.click(clearSearch);
    expect(input).toHaveFocus();
    expect(input).toHaveValue("");
    expect(searchSurface).toHaveAttribute("data-top-row-surface", "");
    expect(screen.queryByRole("button", { name: "Clear collection search" })).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: "alp" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).toHaveFocus();
    expect(input).toHaveValue("");

    fireEvent.change(input, { target: { value: "alp" } });
    expect(screen.queryByRole("link", { name: /Everything/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /alpha/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /beta/ })).not.toBeInTheDocument();
    expect(commandMocks.listGridElements).toHaveBeenCalledTimes(gridCallsBeforeSearch);
  });

  it("ArrowDown from the filter takes the focus to its top row, whichever way the caret got there", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    const keyboardRow = () => document.querySelector("[data-sidebar-mock]")
      ?.getAttribute("data-sidebar-mock-keyboard-row") ?? null;

    fireEvent.keyDown(window, { key: "F", code: "KeyF", metaKey: true, shiftKey: true });
    const input = screen.getByRole("textbox", { name: "Find or create collection" });
    await waitFor(() => {
      expect(input).toHaveFocus();
    });

    fireEvent.change(input, { target: { value: "alp" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });

    expect(input).not.toHaveFocus();
    expect(input).toHaveValue("alp");
    expect(input).not.toHaveAttribute("aria-activedescendant");
    expect(keyboardRow()).toBe("tag:alpha");

    // A character on the row goes on with the query, from the field.
    fireEvent.keyDown(document.body, { key: "h" });
    expect(input).toHaveFocus();
    expect(input).toHaveValue("alph");
    expect(keyboardRow()).toBeNull();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(document.body, { key: "Enter" });

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1");
    });
  });

  // User's decision of 05.11.2026 (SPEC_FRONTEND.md, «RenameElementDialog»): the
  // open element's `Rename…` puts the user in its name in the header, not in the
  // dialog; the dialog stays where that name cannot take the request.
  describe("the open element's Rename…", () => {
    const nameField = () => screen.queryByRole("textbox", { name: "Rename file" });
    const dialogField = () => screen.queryByRole("textbox", { name: "Filename" });
    const name = () => document.querySelector("[data-secondary-detail-element-name]");
    const pressMenu = (trigger: HTMLElement) => {
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
      fireEvent.click(trigger);
    };
    /** The focus the closing menu could still take back has had its turn. */
    const menuGone = async () => {
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    };

    async function renderFeed() {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
    }

    async function openFullPage() {
      await renderFeed();
      fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
      await waitFor(() => {
        expect(document.querySelector("[data-secondary-detail-top-menu]")).toHaveAttribute("data-entered", "true");
      });
      return document.querySelector<HTMLElement>("[data-secondary-detail-top-menu]")!;
    }

    async function openWindow() {
      Object.defineProperty(HTMLElement.prototype, "animate", {
        configurable: true,
        value: vi.fn(() => ({ onfinish: null, cancel: vi.fn() })),
      });
      setElementView("peek");
      await renderFeed();
      fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
      await waitFor(() => {
        const shown = document.querySelector("[data-element-peek]");
        expect(shown).not.toBeNull();
        expect(shown).not.toHaveAttribute("data-element-peek-preparing");
      });
      return document.querySelector<HTMLElement>("[data-element-peek-plate]")!;
    }

    afterEach(() => {
      delete (HTMLElement.prototype as { animate?: unknown }).animate;
      localStorage.removeItem(ELEMENT_VIEW_STORAGE_KEY);
      reloadElementView();
    });

    /** The field stands in `header` as a click would leave it, cursor at the end. */
    async function expectFieldIn(header: HTMLElement) {
      await waitFor(() => expect(nameField()).toHaveFocus());
      await menuGone();
      const field = nameField() as HTMLInputElement;
      expect(field).toHaveFocus();
      expect(header).toContainElement(field);
      expect(field).toHaveValue("alpha-element");
      expect(field.selectionStart).toBe("alpha-element".length);
      expect(field.selectionEnd).toBe("alpha-element".length);
      expect(dialogField()).toBeNull();
      return field;
    }

    it("opens the name in the top row from the `⋯` of the full page", async () => {
      const header = await openFullPage();
      pressMenu(within(header).getByRole("button", { name: "Element actions" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Rename…" }));
      await expectFieldIn(header);
    });

    it("opens the name in the window's header from its `⋯`", async () => {
      const header = await openWindow();
      pressMenu(within(header).getByRole("button", { name: "Element actions" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Rename…" }));
      await expectFieldIn(header);
    });

    it("keeps the focus in the field when ⌘K and Enter chose the item on the full page", async () => {
      const header = await openFullPage();
      fireEvent.keyDown(document.body, { key: "k", metaKey: true });
      fireEvent.keyDown(await screen.findByRole("menuitem", { name: "Rename…" }), { key: "Enter" });
      await expectFieldIn(header);
      // The menu's button is not left drawn as the keyboard's.
      expect(within(header).getByRole("button", { name: "Element actions" })).not.toHaveAttribute("data-top-chrome-keyboard-focus");
    });

    it("keeps the focus in the field when ⌘K and Enter chose the item in the window", async () => {
      const header = await openWindow();
      fireEvent.keyDown(document.body, { key: "k", metaKey: true });
      fireEvent.keyDown(await screen.findByRole("menuitem", { name: "Rename…" }), { key: "Enter" });
      await expectFieldIn(header);
    });

    it("opens the name from the menu of the same element in the sidebar", async () => {
      const header = await openFullPage();
      fireEvent.click(screen.getByRole("button", { name: "Preview menu of alpha-element" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Rename…" }));
      await expectFieldIn(header);
    });

    it("saves on Enter through the same rename as a click on the name", async () => {
      commandMocks.renameElementFile.mockResolvedValue({ old_slug: "alpha-element", new_slug: "gamma-element" });
      const header = await openFullPage();
      pressMenu(within(header).getByRole("button", { name: "Element actions" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Rename…" }));
      const field = await expectFieldIn(header);
      fireEvent.change(field, { target: { value: "gamma-element" } });
      fireEvent.keyDown(field, { key: "Enter" });
      await waitFor(() => expect(commandMocks.renameElementFile).toHaveBeenCalledWith("alpha-element", "gamma-element"));
      await waitFor(() => expect(nameField()).toBeNull());
    });

    async function expectEscapeKeepsName(header: HTMLElement) {
      pressMenu(within(header).getByRole("button", { name: "Element actions" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Rename…" }));
      const field = await expectFieldIn(header);
      fireEvent.change(field, { target: { value: "gamma-element" } });
      fireEvent.keyDown(field, { key: "Escape" });
      expect(nameField()).toBeNull();
      expect(name()).toHaveTextContent("alpha-element");
      expect(commandMocks.renameElementFile).not.toHaveBeenCalled();
    }

    it("keeps the old name on Escape on the full page", async () => {
      await expectEscapeKeepsName(await openFullPage());
    });

    it("keeps the old name on Escape in the window, and the window stays", async () => {
      const header = await openWindow();
      // At rest: while the window grows, Escape reaches it wherever the focus
      // is (SPEC_ELEMENT_PEEK.md, О12).
      await waitFor(() => expect(document.querySelector("[data-peek-piece]")).toBeNull(), { timeout: 3000 });
      await expectEscapeKeepsName(header);
      expect(document.querySelector("[data-element-peek-closing]")).toBeNull();
    });

    it("opens the dialog from the feed's menu when no element is open", async () => {
      await renderFeed();
      fireEvent.click(screen.getByRole("button", { name: "Rename alpha-element in the feed" }));
      await waitFor(() => expect(dialogField()).toHaveValue("alpha-element"));
      expect(nameField()).toBeNull();
    });

    it("opens the dialog from a menu of another element, in the open element and in the sidebar", async () => {
      await openFullPage();
      fireEvent.click(screen.getByRole("button", { name: "Rename related note" }));
      await waitFor(() => expect(dialogField()).toHaveValue("beta-element"));
      expect(nameField()).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(dialogField()).toBeNull());

      fireEvent.click(screen.getByRole("button", { name: "Preview menu of beta-element" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Rename…" }));
      await waitFor(() => expect(dialogField()).toHaveValue("beta-element"));
      expect(nameField()).toBeNull();
    });

    // The search is modal and keeps the focus: the name under it could not.
    it("opens the dialog from a search result that names the open element", async () => {
      await openFullPage();
      fireEvent(window, new CustomEvent("surface-search-shortcut", { detail: { payload: "main" } }));
      await waitFor(() => expect(document.querySelector("[data-element-row-actions]")).not.toBeNull());
      fireEvent.keyDown(screen.getByRole("combobox"), { key: "k", metaKey: true });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Rename…" }));
      await waitFor(() => expect(dialogField()).toHaveValue("alpha-element"));
      expect(nameField()).toBeNull();
    });
  });

  // User's decision of 31.10.2026: the place's name opens no menu; a
  // collection's name renames it with a click, as the open element's file name.
  describe("the place's name in the top row", () => {
    async function renderAt(path: string, grid: string) {
      render(
        <MemoryRouter initialEntries={[path]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => {
        expect(screen.getByTestId("grid")).toHaveTextContent(grid);
      });
    }

    it("names Everything in plain text with no menu, no chevron and nothing to press", async () => {
      await renderAt("/", "__all__:2");
      const place = topPlace("Everything");
      // From the column's line the one inset; the content after it follows on.
      expect(place).toHaveClass("pl-[var(--top-collection-pad-x)]", "pr-0");
      const name = place.querySelector("[data-top-collection-name]") as HTMLElement;
      expect(name).toHaveClass("font-mono", "text-sm", "text-muted-foreground");
      expect(name).not.toHaveClass("hover:text-foreground", "cursor-text");
      expect(place.querySelector("button, [data-menu-chevron]")).toBeNull();
      fireEvent.click(name);
      expect(screen.queryByRole("menu")).toBeNull();
      expect(screen.queryByRole("textbox", { name: "Rename collection" })).toBeNull();
    });

    it("renames the collection with a click and Enter, by the sidebar's command and check", async () => {
      await renderAt("/channel/alpha", "alpha:1");
      const name = topPlace("alpha").querySelector("[data-top-collection-name]") as HTMLElement;
      expect(name).toHaveClass("cursor-text", "hover:text-foreground");
      fireEvent.click(name);
      const field = await screen.findByRole("textbox", { name: "Rename collection" });
      expect(field).toHaveFocus();
      expect(field).toHaveValue("alpha");
      fireEvent.change(field, { target: { value: "Alpha two" } });
      await waitFor(() => expect(commandMocks.checkCollectionName).toHaveBeenCalledWith("alpha", "Alpha two"));
      fireEvent.keyDown(field, { key: "Enter" });
      await waitFor(() => expect(commandMocks.renameChannel).toHaveBeenCalledWith("alpha", "Alpha two"));
      // Saved: the field closes and the collections are read again, as after
      // a rename in the sidebar.
      await waitFor(() => expect(screen.queryByRole("textbox", { name: "Rename collection" })).toBeNull());
      await waitFor(() => expect(commandMocks.listTaxonomySnapshot.mock.calls.length).toBeGreaterThan(1));
    });

    it("keeps the name on Escape and renames nothing", async () => {
      await renderAt("/channel/alpha", "alpha:1");
      fireEvent.click(topPlace("alpha").querySelector("[data-top-collection-name]") as HTMLElement);
      const field = await screen.findByRole("textbox", { name: "Rename collection" });
      fireEvent.change(field, { target: { value: "Something else" } });
      fireEvent.keyDown(field, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("textbox", { name: "Rename collection" })).toBeNull());
      expect(topPlace("alpha")).toBeInTheDocument();
      expect(commandMocks.renameChannel).not.toHaveBeenCalled();
    });
  });

  it("creates a collection from the filter on Enter and opens one already called that", async () => {
    commandMocks.createChannel.mockClear();
    commandMocks.moveCollection.mockClear();
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    const input = screen.getByRole("textbox", { name: "Find or create collection" });
    fireEvent.change(input, { target: { value: "Gamma" } });

    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(commandMocks.createChannel).toHaveBeenCalledWith("Gamma");
    });
    // The backend writes the new page first in the manual order; no reorder
    // rewrites the pages of the rest (SPEC_DEEP_AUDIT.md, Е6.2).
    expect(commandMocks.checkCollectionName).toHaveBeenCalledWith(null, "Gamma");
    expect(input).toHaveValue("");
    expect(commandMocks.moveCollection).not.toHaveBeenCalled();

    // A name already taken, in any case, opens that collection instead.
    fireEvent.change(input, { target: { value: "ALPHA" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(commandMocks.createChannel).toHaveBeenCalledTimes(1);
  });

  describe("a membership change whose menu has closed (SPEC_DEEP_AUDIT.md, Н11)", () => {
    async function renderFeed() {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
    }

    it("sends the selection's Disconnect as one command and says when it changed nothing (Е6.1)", async () => {
      commandMocks.setElementsMembership.mockRejectedValueOnce(
        new Error("“beta-element.md” changed outside Mine; nothing was changed. Try again."),
      );
      await renderFeed();

      fireEvent.click(screen.getByRole("button", { name: "Disconnect the selection from alpha" }));

      expect(await screen.findByText("Could not disconnect 2 elements")).toBeInTheDocument();
      expect(screen.getByText("Nothing changed.")).toBeInTheDocument();
      expect(screen.getByText("“beta-element.md” changed outside Mine; nothing was changed. Try again."))
        .toBeInTheDocument();
      // One command for the whole selection: no element is changed before
      // another fails.
      expect(commandMocks.setElementsMembership).toHaveBeenCalledTimes(1);
      expect(commandMocks.setElementsMembership).toHaveBeenCalledWith(["alpha-element", "beta-element"], "alpha", false);
      expect(commandMocks.removeTag).not.toHaveBeenCalled();
    });

    it("hides the last notice of its kind when the next change succeeds or fails (Е6.1)", async () => {
      commandMocks.setElementsMembership.mockRejectedValueOnce(new Error("first refusal"));
      await renderFeed();
      fireEvent.click(screen.getByRole("button", { name: "Disconnect the selection from alpha" }));
      expect(await screen.findByText("first refusal")).toBeInTheDocument();

      commandMocks.setElementsMembership.mockRejectedValueOnce(new Error("second refusal"));
      fireEvent.click(screen.getByRole("button", { name: "Connect the selection to beta" }));
      expect(await screen.findByText("Could not connect 2 elements")).toBeInTheDocument();
      expect(screen.queryByText("first refusal")).toBeNull();
      expect(screen.getByText("second refusal")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Connect the selection to beta" }));
      await waitFor(() => expect(screen.queryByText("second refusal")).toBeNull());
    });

    it("says when one element's Connect failed (Е6.3)", async () => {
      commandMocks.addTag.mockRejectedValueOnce(new Error("Collection “beta” has no page; nothing was written."));
      await renderFeed();

      fireEvent.click(screen.getByRole("button", { name: "Connect alpha-element to beta" }));

      expect(await screen.findByText("Could not connect the element")).toBeInTheDocument();
      expect(screen.getByText("Collection “beta” has no page; nothing was written.")).toBeInTheDocument();
    });
  });

  // SPEC_DEEP_AUDIT.md, Е6.15: the opening screen speaks of a space.
  it("says the space is opening in the words of the dictionary", async () => {
    commandMocks.openVault.mockImplementation(() => new Promise<VaultOpenResult>(() => {}));
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Opening space…")).toBeInTheDocument();
    expect(screen.queryByText(/vault/i)).toBeNull();
  });

  /// SPEC_DEEP_AUDIT.md, Е6.17: the notes a pass could not read are named by
  /// the space's notice; a pass that reads them takes it away. Before, they
  /// were in the journal only.
  it("names the notes a pass of the space could not read", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
    const pass = (errorFiles: Array<{ path: string; kind: string; message: string }>) => {
      act(() => {
        window.dispatchEvent(new CustomEvent("vault-freshness-changed", {
          detail: {
            payload: {
              vault_path: "/vault",
              generation: 2,
              state: errorFiles.length > 0 ? "degraded" : "fresh",
              joined_callers: 0,
              inventory_markdown: 3,
              content_reads: 1,
              database_writes: 0,
              error_count: errorFiles.length,
              error_files: errorFiles,
              elapsed_ms: 5,
              fast_path_hits: 0,
            },
          },
        }));
      });
    };

    pass([{ path: "Elements/Broken.md", kind: "parse", message: "the properties are not valid YAML" }]);

    expect(await screen.findByText("Could not read 1 note")).toBeInTheDocument();
    expect(screen.getByText("Mine shows the space without them.")).toBeInTheDocument();
    expect(screen.getByText("“Broken.md”: the properties are not valid YAML")).toBeInTheDocument();

    pass([]);
    await waitFor(() => expect(screen.queryByText("Could not read 1 note")).toBeNull());
  });

  // ⌘V is the Edit menu's stock Paste: in a tab page, a child webview, the
  // menu takes the chord first, and the page gets the `paste` event, never a
  // ⌘V keydown (SPEC_KEYBOARD.md, «Global»).
  describe("⌘V into the feed (SPEC_DEEP_AUDIT.md, Е6.4; SPEC_KEYBOARD.md, «Global»)", () => {
    async function renderFeed() {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
    }

    /** What reaches the page from Edit → Paste: WebKit aims it at the selection,
     *  the page's body when nothing is selected. */
    const menuPaste = (target: Element = document.body) => fireEvent.paste(target);

    it("pastes into the feed on the menu's paste event, which nothing else on the page took", async () => {
      await renderFeed();

      const taken = !menuPaste();

      expect(taken).toBe(true);
      await waitFor(() => expect(commandMocks.readClipboardPayload).toHaveBeenCalledTimes(1));
    });

    it("does not answer a ⌘V keydown, so a page that gets both pastes once", async () => {
      await renderFeed();

      const unanswered = fireEvent.keyDown(window, { key: "v", code: "KeyV", metaKey: true });
      await act(async () => {
        await Promise.resolve();
      });

      expect(unanswered).toBe(true);
      expect(commandMocks.readClipboardPayload).not.toHaveBeenCalled();
    });

    it("leaves the paste to a field, a dialog and an open element", async () => {
      await renderFeed();

      const field = screen.getByRole("textbox", { name: "Find or create collection" });
      field.focus();
      expect(menuPaste(field)).toBe(true);

      // A dialog holds the focus while the selection, and the event, stay on the body.
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      const button = document.createElement("button");
      dialog.append(button);
      document.body.append(dialog);
      button.focus();
      expect(menuPaste()).toBe(true);
      dialog.remove();

      fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
      await screen.findByTestId("detail-title");
      expect(menuPaste()).toBe(true);

      await act(async () => {
        await Promise.resolve();
      });
      expect(commandMocks.readClipboardPayload).not.toHaveBeenCalled();
    });

    it("says when the pasted element could not be created", async () => {
      commandMocks.readClipboardPayload.mockResolvedValueOnce({ kind: "text", text: "A note" } as never);
      commandMocks.createElementFile.mockRejectedValueOnce(new Error("The disk is full."));
      await renderFeed();

      menuPaste();

      expect(await screen.findByText("Could not create an element")).toBeInTheDocument();
      expect(screen.getByText("The disk is full.")).toBeInTheDocument();
    });

    it("pastes again when ⌘V comes while the last paste is still being created", async () => {
      let finishFirst!: () => void;
      commandMocks.readClipboardPayload.mockResolvedValue({ kind: "text", text: "A note" } as never);
      commandMocks.createElementFile
        .mockImplementationOnce(() => new Promise<IndexedElement>((resolve) => {
          finishFirst = () => resolve({} as IndexedElement);
        }))
        .mockResolvedValueOnce({} as IndexedElement);
      await renderFeed();

      menuPaste();
      await waitFor(() => expect(commandMocks.createElementFile).toHaveBeenCalledTimes(1));
      menuPaste();
      await act(async () => finishFirst());

      await waitFor(() => expect(commandMocks.createElementFile).toHaveBeenCalledTimes(2));
      commandMocks.readClipboardPayload.mockResolvedValue({ kind: "empty" } as never);
    });
  });

  describe("one way to create a collection (SPEC_DEEP_AUDIT.md, Е6.2)", () => {
    async function renderFeed() {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
    }

    it("creates from the sidebar without rewriting the other collection pages or leaving the place", async () => {
      await renderFeed();

      fireEvent.click(screen.getByRole("button", { name: "Create collection gamma" }));

      await waitFor(() => expect(commandMocks.createChannel).toHaveBeenCalledWith("gamma"));
      // The new page takes the first place itself: no reorder writes the
      // pages of the rest.
      await waitFor(() => expect(commandMocks.listTaxonomySnapshot.mock.calls.length).toBeGreaterThan(1));
      expect(commandMocks.moveCollection).not.toHaveBeenCalled();
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    // Decisions of 16.11.2026: `+` and ⇧⌘N make a collection at once, an
    // untitled one with the filter empty, with no window or row to name it.
    it("makes an untitled collection at once with ⇧⌘N, the sidebar closed too: no window, no reorder, the place stays", async () => {
      commandMocks.createUntitledChannel.mockResolvedValue({ tag: "Untitled Collection" } as ChannelDto);
      sidebarResizeState.collapsed = true;
      await renderFeed();

      fireEvent.keyDown(window, { key: "N", code: "KeyN", metaKey: true, shiftKey: true });

      await waitFor(() => expect(commandMocks.createUntitledChannel).toHaveBeenCalledTimes(1));
      expect(commandMocks.createChannel).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog", { name: "New collection" })).toBeNull();
      await act(async () => {
        await Promise.resolve();
      });
      expect(commandMocks.moveCollection).not.toHaveBeenCalled();
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    it("makes the collection named in the filter with +, and opens the creation row for a taken name", async () => {
      commandMocks.createChannel.mockResolvedValue({ tag: "gamma" } as ChannelDto);
      commandMocks.checkCollectionName.mockImplementation(async (_oldTag, name) => (
        name.toLowerCase() === "alpha" ? "A collection named \"alpha\" already exists." : null
      ));
      await renderFeed();
      const filter = screen.getByRole("textbox", { name: "Find or create collection" });
      const plus = screen.getByRole("button", { name: "New Collection" });

      fireEvent.change(filter, { target: { value: " gamma " } });
      fireEvent.click(plus);
      await waitFor(() => expect(commandMocks.createChannel).toHaveBeenCalledWith("gamma"));
      expect(commandMocks.createUntitledChannel).not.toHaveBeenCalled();
      await waitFor(() => expect(filter).toHaveValue(""));

      commandMocks.createChannel.mockClear();
      fireEvent.change(filter, { target: { value: "Alpha" } });
      fireEvent.click(plus);
      await waitFor(() => expect(document.querySelector("[data-sidebar-mock-creating]")).not.toBeNull());
      expect(commandMocks.createChannel).not.toHaveBeenCalled();
      expect(filter).toHaveValue("Alpha");
      commandMocks.checkCollectionName.mockImplementation(async () => null);
    });
  });

  describe("a collection exists only as its page (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md)", () => {
    /// The taxonomy of a space where elements also link `pageless`, a name with
    /// no collection page.
    function withPagelessLink() {
      commandMocks.listTaxonomySnapshot.mockResolvedValue({
        generation: 1,
        tags: [
          { tag: "pageless", count: 3 },
          { tag: "alpha", count: 1 },
          { tag: "beta", count: 1 },
        ],
        channels: ["alpha", "beta"].map((tag, position) => ({
          tag,
          title: tag,
          description: null,
          color: null,
          icon: null,
          position,
          created_at: "2026-04-17T00:00:00Z",
          element_count: 1,
        })),
        total_elements: 2,
        memberships: [],
      });
    }

    it("lists only the collection pages in the sidebar (К1, К9)", async () => {
      withPagelessLink();
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));

      const sidebar = document.querySelector("[data-sidebar-mock]") as HTMLElement;
      expect(within(sidebar).getAllByRole("link").map((link) => link.textContent)).toEqual([
        "Everything 2",
        "alpha",
        "beta",
      ]);
    });

    it("makes the place of a name without a page Everything (К1, В18)", async () => {
      withPagelessLink();
      render(
        <MemoryRouter initialEntries={["/channel/pageless"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );

      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
      expect(topPlace("Everything")).toBeInTheDocument();
    });

    it("creates the page before an element's Create collection connects the element (К5)", async () => {
      // The page takes the first free name; the element joins that collection.
      commandMocks.createChannel.mockImplementationOnce(async (tag: string) => ({
        tag: `${tag} (2)`,
        description: null,
        color: null,
        icon: null,
        position: 2,
        created_at: "2026-04-17T00:00:00Z",
        element_count: 0,
      }));
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));

      fireEvent.click(screen.getByRole("button", { name: "Create gamma for alpha-element" }));

      await waitFor(() => expect(commandMocks.addTag).toHaveBeenCalledWith("alpha-element", "gamma (2)"));
      expect(commandMocks.createChannel).toHaveBeenCalledWith("gamma");
      expect(commandMocks.createChannel.mock.invocationCallOrder[0]).toBeLessThan(
        commandMocks.addTag.mock.invocationCallOrder[0]!,
      );
      expect(commandMocks.addTag).toHaveBeenCalledTimes(1);
    });

    it("creates the page before the group selection's Create collection connects the elements (К5)", async () => {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));

      fireEvent.click(screen.getByRole("button", { name: "Create gamma for the selection" }));

      // The selection joins in one command (SPEC_DEEP_AUDIT.md, Е6.1).
      await waitFor(() => expect(commandMocks.setElementsMembership).toHaveBeenCalledTimes(1));
      expect(commandMocks.createChannel).toHaveBeenCalledWith("gamma");
      expect(commandMocks.setElementsMembership).toHaveBeenCalledWith(["alpha-element", "beta-element"], "gamma", true);
      expect(commandMocks.createChannel.mock.invocationCallOrder[0]).toBeLessThan(
        commandMocks.setElementsMembership.mock.invocationCallOrder[0]!,
      );
      expect(commandMocks.addTag).not.toHaveBeenCalled();
    });

    it("connects nothing when the page cannot be made (К5)", async () => {
      commandMocks.createChannel.mockRejectedValueOnce(new Error("A collection named \"gamma\" already exists."));
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
      const taxonomyReads = commandMocks.listTaxonomySnapshot.mock.calls.length;

      fireEvent.click(screen.getByRole("button", { name: "Create gamma for alpha-element" }));

      await waitFor(() => {
        expect(commandMocks.listTaxonomySnapshot.mock.calls.length).toBeGreaterThan(taxonomyReads);
      });
      expect(commandMocks.addTag).not.toHaveBeenCalled();
      // The picker's row was cleared by the press: the refusal is a notice
      // of this tab (SPEC_DEEP_AUDIT.md, Е6.2, Н11).
      expect(await screen.findByText("Could not create the collection")).toBeInTheDocument();
      expect(screen.getByText("A collection named \"gamma\" already exists.")).toBeInTheDocument();
    });
  });

  it("opens sidebar search from the native Shift-Command-F menu accelerator event", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    const gridCallsBeforeSearch = commandMocks.listGridElements.mock.calls.length;

    fireEvent(
      window,
      new CustomEvent("surface-search-shortcut", {
        detail: { payload: "sidebar" },
      }),
    );

    const input = screen.getByRole("textbox", { name: "Find or create collection" });
    await waitFor(() => {
      expect(input).toHaveFocus();
    });
    expect(commandMocks.listGridElements).toHaveBeenCalledTimes(gridCallsBeforeSearch);
  });

  it("lets Grid own feed keyboard focus and sends a restore request after Detail closes", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    expect(screen.getByTestId("grid-keyboard-disabled")).toHaveTextContent("false");
    expect(screen.getByTestId("grid-detail-open")).toHaveTextContent("false");
    expect(screen.getByTestId("grid-restore")).toHaveTextContent("none:0");

    fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
    await waitFor(() => {
      expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element");
    });
    expect(screen.getByTestId("grid-keyboard-disabled")).toHaveTextContent("true");
    expect(screen.getByTestId("grid-detail-open")).toHaveTextContent("true");

    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    await waitFor(() => {
      expect(screen.getByTestId("grid-restore")).toHaveTextContent("alpha-element:1");
    });
  });

  it("copies the open element markdown path with Command-L", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
    await waitFor(() => {
      expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element");
    });

    fireEvent.keyDown(screen.getByTestId("detail-title"), { key: "l", metaKey: true });

    expect(clipboardWriteText).toHaveBeenCalledWith("/vault/alpha-element.md");
    // Through the native clipboard, never the web API: WKWebView rejects the
    // latter whenever focus has moved, and the rejection is invisible.
    expect(webClipboardWriteText).not.toHaveBeenCalled();
  });

  it("does not copy an element path with Command-L when Detail is closed", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    fireEvent.keyDown(window, { key: "l", metaKey: true });

    expect(clipboardWriteText).not.toHaveBeenCalled();
  });

  it("navigates route history with Command brackets", async () => {
    render(
      <MemoryRouter
        initialEntries={["/", "/channel/alpha", "/channel/beta"]}
        initialIndex={2}
      >
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("beta:1");
    });

    fireEvent.keyDown(window, { key: "[", code: "BracketLeft", metaKey: true });

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1");
    });

    fireEvent.keyDown(window, { key: "]", code: "BracketRight", metaKey: true });

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("beta:1");
    });
  });

  it("allows route history shortcuts from an open Detail surface", async () => {
    render(
      <MemoryRouter initialEntries={["/", "/channel/alpha"]} initialIndex={1}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1");
    });
    fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
    await waitFor(() => {
      expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element");
    });

    fireEvent.keyDown(screen.getByTestId("detail-title"), {
      key: "[",
      code: "BracketLeft",
      metaKey: true,
    });

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });
    expect(screen.queryByTestId("detail-title")).not.toBeInTheDocument();
  });

  it("keeps sidebar channel order from channel positions when tag counts change", async () => {
    commandMocks.listTaxonomySnapshot.mockResolvedValue({
      generation: 1,
      tags: [
        { tag: "beta", count: 9 },
        { tag: "loose", count: 5 },
        { tag: "alpha", count: 1 },
      ],
      channels: [
        {
          tag: "alpha",
          description: null,
          color: null,
          icon: null,
          position: 0,
          created_at: "2026-04-17T00:00:00Z",
          element_count: 1,
        },
        {
          tag: "beta",
          description: null,
          color: null,
          icon: null,
          position: 1,
          created_at: "2026-04-17T00:00:00Z",
          element_count: 9,
        },
      ],
      total_elements: 2,
      memberships: [],
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole("link", { name: "alpha" })).toBeInTheDocument();
    });

    // "loose" has no collection page: elements name it, but it is no
    // collection and no row (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К1).
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Everything 2",
      "alpha",
      "beta",
    ]);
  });

  it("opens a space with no finished index without covering the window, and reads it again once built (Х28)", async () => {
    commandMocks.openVault.mockResolvedValue(
      vaultOpenResult({
        derived_store_ready: false,
      }),
    );

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByTestId("grid")).toBeInTheDocument());
    // The opening notice is the only sign; no screen covers the feed (П31).
    expect(screen.queryByText("Preparing library…")).toBeNull();
    const readsBefore = commandMocks.listGridElements.mock.calls.length;

    fireEvent(
      window,
      new CustomEvent("vault-sync-finished", {
        detail: {
          payload: {
            path: "/vault",
            indexed: 2,
            errors: 0,
            error: null,
          },
        },
      }),
    );

    // The first pass landed: every route reads the snapshot it built.
    await waitFor(() => {
      expect(commandMocks.listGridElements.mock.calls.length).toBeGreaterThan(readsBefore);
    });
  });

  it("routes detail deletion through the media confirmation dialog", async () => {
    commandMocks.prepareDeleteElement.mockResolvedValue({
      slug: "alpha-element",
      markdown_file: "alpha-element.md",
      unused_media: [
        {
          path: "photo.png",
          file_name: "photo.png",
          kind: "image",
          referenced_by: [],
        },
      ],
      shared_media: [],
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete detail" }));

    await waitFor(() => {
      expect(commandMocks.prepareDeleteElement).toHaveBeenCalledWith("alpha-element");
    });
    expect(commandMocks.deleteElement).not.toHaveBeenCalled();
    expect(await screen.findByText("Delete element?")).toBeInTheDocument();
    expect(screen.getByText(/1 media file is only used by this element/)).toBeInTheDocument();

    const deletedSlugs: string[] = [];
    const onElementDeleted = (event: Event) => {
      const slug = (event as CustomEvent<{ slug?: string }>).detail?.slug;
      if (slug) deletedSlugs.push(slug);
    };
    window.addEventListener("element-deleted", onElementDeleted);
    fireEvent.click(screen.getByRole("button", { name: "Keep media" }));

    await waitFor(() => {
      expect(commandMocks.deleteElement).toHaveBeenCalledWith("alpha-element", false, []);
    });
    // Optimistic notice for overlay-owned result sets fires on confirm.
    expect(deletedSlugs).toEqual(["alpha-element"]);
    window.removeEventListener("element-deleted", onElementDeleted);
    // The deleted element was the open one: it closes.
    expect(document.querySelector("[data-detail-root]")).toBeNull();
  });

  it("keeps the open element open when a row over it deletes another element", async () => {
    commandMocks.prepareDeleteElement.mockResolvedValue({
      slug: "beta-element",
      markdown_file: "beta-element.md",
      unused_media: [],
      shared_media: [],
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete related note" }));
    expect(await screen.findByText("Delete element?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(commandMocks.deleteElement).toHaveBeenCalledWith("beta-element", false, []);
    });
    expect(document.querySelector("[data-detail-root]")).not.toBeNull();
    expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element");
  });

  // User's decision of 11.10.2026: the window waits for its plan and opens at
  // its final width, never as a narrow "checking" window that widens.
  it("opens the delete window once its plan is here, at its final width", async () => {
    let resolvePlan: (plan: DeleteElementPlan) => void = () => {};
    commandMocks.prepareDeleteElement.mockImplementation(
      () => new Promise<DeleteElementPlan>((resolve) => {
        resolvePlan = resolve;
      }),
    );

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete detail" }));
    await waitFor(() => {
      expect(commandMocks.prepareDeleteElement).toHaveBeenCalledWith("alpha-element");
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();

    await act(async () => {
      resolvePlan({
        slug: "alpha-element",
        markdown_file: "alpha-element.md",
        unused_media: [{ path: "photo.png", file_name: "photo.png", kind: "image", referenced_by: [] }],
        shared_media: [],
      });
    });

    expect(await screen.findByRole("alertdialog")).toHaveAttribute("data-modal-width", "content");
  });

  // Decision of 11.10.2026: Delete checks the files against the notes on
  // disk; a file the window offered that another note uses stays, and a
  // notice says so. A file the window already said would stay is no news.
  it("tells which offered file Delete kept because another note uses it", async () => {
    const photo = { path: "Media/photo.png", file_name: "photo.png", kind: "image" as const, referenced_by: [] };
    const lone = { path: "Media/lone.png", file_name: "lone.png", kind: "image" as const, referenced_by: [] };
    const shared = { path: "Media/shared.png", file_name: "shared.png", kind: "image" as const, referenced_by: ["beta-element"] };
    commandMocks.prepareDeleteElement.mockResolvedValue({
      slug: "alpha-element",
      markdown_file: "alpha-element.md",
      unused_media: [photo, lone],
      shared_media: [shared],
    });
    commandMocks.deleteElement.mockResolvedValue({
      removed: true,
      kept_media: [shared, { ...photo, referenced_by: ["Elements/Late"] }],
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete detail" }));
    expect(await screen.findByText("Delete element?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      // SPEC_DEEP_AUDIT.md, Е1.12: the files the window offered go with the
      // deletion, which takes no other.
      expect(commandMocks.deleteElement).toHaveBeenCalledWith(
        "alpha-element",
        true,
        ["Media/photo.png", "Media/lone.png"],
      );
    });
    expect(await screen.findByText("Media kept")).toBeInTheDocument();
    expect(document.querySelector("[data-delete-kept-media]")).toHaveTextContent(
      "photo.png is used by another element and stayed in the space.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Media kept")).toBeNull();
  });

  // DESIGN_SYSTEM.md, «Сбой после закрытия окна» (11.10.2026): the window
  // closed on the press, so a failed delete is a notice of this tab, never
  // only the console; the next delete hides it.
  it("tells in a notice that the element was not deleted", async () => {
    commandMocks.deleteElement.mockRejectedValueOnce(new Error("Permission denied (os error 13)"));

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete detail" }));
    expect(await screen.findByText("Delete element?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    expect(await screen.findByText("Could not delete the element")).toBeInTheDocument();
    expect(document.querySelector('[data-delete-failed-notice="element"]')).toHaveTextContent(
      "Permission denied (os error 13)",
    );

    // The next delete hides the last one's notice.
    fireEvent.click(screen.getByRole("button", { name: "Open beta-element" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete detail" }));
    await waitFor(() => {
      expect(screen.queryByText("Could not delete the element")).toBeNull();
    });
  });

  // Decision of 14.10.2026: notices stand 16 px above the bottom bar's top
  // edge, read from where the bar stands in the window, not over the bar.
  it("puts the notice corner 16 px above the bottom bar", async () => {
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const top = this.hasAttribute("data-bottom-action-bar") ? 727 : 0;
      return { top, bottom: top + 40, left: 0, right: 1024, width: 1024, height: 40, x: 0, y: top, toJSON: () => ({}) };
    });
    try {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
      expect(document.querySelector("[data-bottom-action-bar]")).not.toBeNull();
      expect(document.documentElement.style.getPropertyValue("--notification-bottom"))
        .toBe(`${window.innerHeight - 727 + 16}px`);
    } finally {
      rect.mockRestore();
    }
  });

  // Live case of 14.10.2026: the first refusal of a delete showed nothing and
  // only a second press told it. A refusal that comes later, as the real one
  // does after the Trash answered, shows at the first press, and the element
  // stays in the feed.
  it("tells the first refusal of a delete that answers late", async () => {
    const REFUSED_TRASH = "Could not move “alpha-element.md” to the Trash. Nothing was deleted.\n"
      + "Allow Mine to access iCloud Drive in System Settings, Privacy & Security, Files and Folders.";
    commandMocks.deleteElement.mockImplementationOnce(
      () => new Promise((_, reject) => {
        setTimeout(() => reject(new Error(REFUSED_TRASH)), 50);
      }),
    );

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete detail" }));
    expect(await screen.findByText("Delete element?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    expect(await screen.findByText("Could not delete the element")).toBeInTheDocument();
    const notice = document.querySelector('[data-delete-failed-notice="element"]');
    // Two lines: the refusal with the file's name, then where to allow access.
    expect(notice?.textContent).toBe(REFUSED_TRASH);
    expect(notice?.parentElement).toHaveClass("whitespace-pre-line");
    expect(commandMocks.deleteElement).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
  });

  // SPEC_DEEP_AUDIT.md, Е1.3 (Н2): the collection goes in one backend
  // command, so a failure changed nothing and says so.
  it("tells that the collection was not deleted and that nothing changed", async () => {
    commandMocks.deleteChannel.mockRejectedValueOnce(new Error("The page is locked"));

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Delete collection alpha" }));

    expect(await screen.findByText("Could not delete the collection")).toBeInTheDocument();
    expect(commandMocks.deleteChannel).toHaveBeenCalledTimes(1);
    expect(commandMocks.deleteChannel).toHaveBeenCalledWith("alpha");
    expect(document.querySelector('[data-delete-failed-summary="collection"]')).toHaveTextContent(
      "Nothing changed.",
    );
    expect(document.querySelector('[data-delete-failed-notice="collection"]')).toHaveTextContent(
      "The page is locked",
    );

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Could not delete the collection")).toBeNull();
  });

  // Е1.3: an element the deletion could not change keeps its link, and the tab
  // says which.
  it("names the elements that still link a deleted collection", async () => {
    commandMocks.deleteChannel.mockResolvedValueOnce({
      deleted: true,
      kept_links: ["Elements/Locked"],
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Delete collection beta" }));

    expect(await screen.findByText("Links kept")).toBeInTheDocument();
    expect(commandMocks.deleteChannel).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-delete-kept-links]")).toHaveTextContent(
      "“Locked” could not be changed and still links to “beta”.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Links kept")).toBeNull();
  });

  // SPEC_GROUP_SELECTION.md, «Окно»: a non-empty `kept_media` of the group
  // delete shows `Media kept` in this tab, as after one element.
  it("tells which offered file the group delete kept", async () => {
    commandMocks.deleteElements.mockResolvedValueOnce({
      removed: 2,
      kept_media: [
        { path: "Media/photo.png", file_name: "photo.png", kind: "image", referenced_by: ["Elements/Late"] },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    fireEvent.click(screen.getByRole("button", { name: "Delete the selection with its media" }));

    await waitFor(() => {
      expect(commandMocks.deleteElements).toHaveBeenCalledWith(
        ["alpha-element", "beta-element"],
        true,
        ["Media/photo.png"],
      );
    });
    expect(await screen.findByText("Media kept")).toBeInTheDocument();
    expect(document.querySelector("[data-delete-kept-media]")).toHaveTextContent(
      "photo.png is used by another element and stayed in the space.",
    );
  });

  it("updates the open detail when element:renamed arrives", async () => {
    let renamed = false;
    commandMocks.listGridElements.mockImplementation(async () => ({
      generation: 1,
      elements: renamed
        ? [{ ...element(1, "Renamed Alpha"), title: "Renamed Alpha" }]
        : [{ ...element(1, "alpha-element"), title: "Alpha Title" }],
      total_elements: 1,
      has_more: false,
    }));
    commandMocks.getElement.mockImplementation(async (slug: string) =>
      slug === "Renamed Alpha"
        ? indexedElement(1, "Renamed Alpha", "Renamed Alpha")
        : indexedElement(1, slug, "Alpha Title"),
    );

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:1");
    });

    fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));

    await waitFor(() => {
      expect(screen.getByTestId("detail-title")).toHaveTextContent("Alpha Title");
      expect(screen.getByTestId("grid-title-alpha-element")).toHaveTextContent("Alpha Title");
    });

    renamed = true;
    fireEvent(
      window,
      new CustomEvent("element:renamed", {
        detail: {
          payload: {
            old_slug: "alpha-element",
            new_slug: "Renamed Alpha",
          },
        },
      }),
    );

    await waitFor(() => {
      expect(commandMocks.getElement).toHaveBeenCalledWith("Renamed Alpha");
      expect(screen.getByTestId("detail-title")).toHaveTextContent("Renamed Alpha");
      expect(screen.getByTestId("grid-title-Renamed Alpha")).toHaveTextContent("Renamed Alpha");
    });
  });

  // SPEC_ELEMENT_NAMING.md, ЭН7.4, step 6: after the folder of elements
  // moved, the feed reads its rows again, with their new paths, and the open
  // element follows. On 26.11.2026 the feed kept asking pictures by the old
  // paths.
  it("reads the feed again with the new paths when the folder of elements moved", async () => {
    let moved = false;
    commandMocks.listGridElements.mockImplementation(async () => ({
      generation: moved ? 2 : 1,
      elements: [{ ...element(1, moved ? "Elements/alpha-element" : "Old/alpha-element"), title: "Alpha Title" }],
      total_elements: 1,
      has_more: false,
    }));
    commandMocks.getElement.mockImplementation(async (slug: string) => indexedElement(1, slug, "Alpha Title"));

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId("grid-title-Old/alpha-element")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Open Old/alpha-element" }));
    await waitFor(() => expect(screen.getByTestId("detail-title")).toHaveTextContent("Alpha Title"));
    const readsBefore = commandMocks.listGridElements.mock.calls.length;

    moved = true;
    fireEvent(
      window,
      new CustomEvent("element-folder-moved", { detail: { payload: { from: "Old/", to: "Elements/" } } }),
    );

    await waitFor(() => {
      expect(commandMocks.listGridElements.mock.calls.length).toBeGreaterThan(readsBefore);
      expect(screen.getByTestId("grid-title-Elements/alpha-element")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("grid-title-Old/alpha-element")).not.toBeInTheDocument();
  });

  it("re-reads the feed from its first element in the chosen order (SPEC_FEED_DISPLAY.md, Д8)", async () => {
    commandMocks.listGridElements.mockImplementation(async (_tag, _offset, limit, order) => {
      if (isSearchOverlayQuery(limit, order)) return gridSnapshot([]);
      return order === "oldest"
        ? gridSnapshot([element(1, "oldest-element"), element(2, "newest-element")])
        : gridSnapshot([element(2, "newest-element"), element(1, "oldest-element")]);
    });
    try {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
      expect(commandMocks.listGridElements).toHaveBeenLastCalledWith(undefined, 0, 200, "newest");

      act(() => setFeedSort("oldest"));

      await waitFor(() => {
        expect(commandMocks.listGridElements).toHaveBeenLastCalledWith(undefined, 0, 200, "oldest");
      });
      await waitFor(() => {
        expect(screen.getByTestId("grid-previews").textContent?.startsWith("oldest-element")).toBe(true);
      });
    } finally {
      window.localStorage.clear();
      reloadFeedDisplay();
    }
  });

  /// SPEC_DEEP_AUDIT.md, Е6.7: Sort and Show are the whole app's (SPEC_TABS.md,
  /// В78), so the order another tab chose reaches this one; before, each
  /// tab kept the one it read at its start.
  it("takes Sort and Show chosen in another tab (Д18)", async () => {
    commandMocks.listGridElements.mockImplementation(async (_tag, _offset, limit, order) => {
      if (isSearchOverlayQuery(limit, order)) return gridSnapshot([]);
      return order === "oldest"
        ? gridSnapshot([element(1, "oldest-element"), element(2, "newest-element")])
        : gridSnapshot([element(2, "newest-element"), element(1, "oldest-element")]);
    });
    try {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
      expect(commandMocks.listGridElements).toHaveBeenLastCalledWith(undefined, 0, 200, "newest");

      // The other tab's write may reach this page's storage after the event:
      // the event carries the value.
      act(() => {
        window.dispatchEvent(new CustomEvent("settings-changed", {
          detail: { payload: { key: "mine.feed.sort:space", value: "oldest" } },
        }));
      });

      await waitFor(() => {
        expect(commandMocks.listGridElements).toHaveBeenLastCalledWith(undefined, 0, 200, "oldest");
      });
      expect(getFeedDisplay().sort).toBe("oldest");

      act(() => {
        window.dispatchEvent(new CustomEvent("settings-changed", {
          detail: { payload: { key: "mine.feed.show:space", value: "media" } },
        }));
      });
      expect(getFeedDisplay().show).toBe("media");
    } finally {
      window.localStorage.clear();
      reloadFeedDisplay();
    }
  });

  it("reads a space in its own order from the first page, once (Д18)", async () => {
    window.localStorage.setItem("mine.feed.sort:reading", "oldest");
    window.localStorage.setItem("mine.feed.show:reading", "media");
    commandMocks.openVault.mockResolvedValue(vaultOpenResult({ vault_id: "reading" }));
    commandMocks.listGridElements.mockReset();
    commandMocks.listGridElements.mockImplementation(async (_tag, _offset, limit, order) =>
      isSearchOverlayQuery(limit, order) ? gridSnapshot([]) : gridSnapshot([element(1, "oldest-element"), element(2, "newest-element")]));
    try {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
      expect(getFeedDisplay()).toMatchObject({ sort: "oldest", show: "media" });
      const reads = commandMocks.listGridElements.mock.calls.filter(([, , limit, order]) => !isSearchOverlayQuery(limit, order));
      expect(reads.map(([, , , order]) => order)).toEqual(["oldest"]);
    } finally {
      window.localStorage.clear();
      reloadFeedDisplay();
    }
  });

  it("keeps the feed continuous when the order changes with pages loaded (Д8, В5.1)", async () => {
    const elements = Array.from({ length: 600 }, (_, index) => element(index + 1, `element-${index + 1}`));
    const ordered = (order?: string) => (order === "oldest" ? elements : [...elements].reverse());
    const slugsOf = (order: string, count: number) =>
      ordered(order).slice(0, count).map((item) => item.slug).join(",");
    // Pages of the new order wait until the test answers them, in the order it
    // chooses; every other page is answered at once.
    const held = new Map<number, () => void>();
    let holdOldest = true;
    commandMocks.listGridElements.mockImplementation(async (_tag, offset = 0, limit = 200, order) => {
      if (isSearchOverlayQuery(limit, order)) return gridSnapshot([]);
      const page = () => gridSnapshot(
        ordered(order).slice(offset, offset + limit),
        elements.length,
        offset + limit < elements.length,
      );
      if (order === "oldest" && holdOldest) {
        return new Promise<GridSnapshot>((resolve) => held.set(offset, () => resolve(page())));
      }
      return page();
    });
    try {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      // The first page and the one warmed behind it.
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:400"));

      act(() => setFeedSort("oldest"));
      await waitFor(() => expect(held.has(0)).toBe(true));
      // The feed asks for more while the new order's first page is on its way.
      fireEvent.click(screen.getByRole("button", { name: "Load more elements" }));

      holdOldest = false;
      await act(async () => {
        held.get(0)?.();
        await Promise.resolve();
      });
      await act(async () => {
        held.get(400)?.();
        await Promise.resolve();
      });

      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:400"));
      expect(screen.getByTestId("grid-slugs").textContent).toBe(slugsOf("oldest", 400));

      // Paging goes on from where the new order's list ends.
      fireEvent.click(screen.getByRole("button", { name: "Load more elements" }));
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:600"));
      expect(screen.getByTestId("grid-slugs").textContent).toBe(slugsOf("oldest", 600));
    } finally {
      window.localStorage.clear();
      reloadFeedDisplay();
    }
  });

  it("keeps a failed feed re-read visible, reads it again and then pages on (Г4.1, Д1.4)", async () => {
    const elements = Array.from({ length: 600 }, (_, index) => element(index + 1, `element-${index + 1}`));
    const page = (offset: number, limit: number) => gridSnapshot(
      elements.slice(offset, offset + limit),
      elements.length,
      offset + limit < elements.length,
    );
    let failReread = false;
    commandMocks.listGridElements.mockImplementation(async (_tag, offset = 0, limit = 200, order) => {
      if (isSearchOverlayQuery(limit, order)) return gridSnapshot([]);
      if (offset === 0 && failReread) {
        failReread = false;
        throw new Error("Feed read failed");
      }
      return page(offset, limit);
    });
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    // The first page and the one warmed behind it.
    await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:400"));

    // The re-read of the feed fails while the collections read is still out.
    const taxonomy = deferred<TaxonomySnapshot>();
    commandMocks.listTaxonomySnapshot.mockReturnValueOnce(taxonomy.promise);
    failReread = true;
    const readsBefore = commandMocks.listGridElements.mock.calls.length;
    fireEvent(window, new CustomEvent("vault-sync-finished", {
      detail: { payload: { path: "/vault", indexed: 600, errors: 0, error: null } },
    }));
    await waitFor(() => expect(screen.getByText("Feed read failed")).toBeInTheDocument());

    // The collections answer later: the feed's error is not theirs to clear.
    await act(async () => {
      taxonomy.resolve({ generation: 2, tags: [], channels: [], total_elements: 600, memberships: [] });
      await taxonomy.promise;
    });
    expect(screen.getByText("Feed read failed")).toBeInTheDocument();
    // The list on screen stays, and paging waits for the retry instead of
    // asking a failing store again (Д1.4).
    expect(screen.getByTestId("grid")).toHaveTextContent("__all__:400");
    fireEvent.click(screen.getByRole("button", { name: "Load more elements" }));
    expect(commandMocks.listGridElements.mock.calls.slice(readsBefore)).not.toContainEqual(
      [undefined, 400, 200, "newest"],
    );

    // The failed read is retried on its own and its answer clears the error.
    await waitFor(
      () => expect(screen.queryByText("Feed read failed")).not.toBeInTheDocument(),
      { timeout: 3000 },
    );
    expect(commandMocks.listGridElements.mock.calls.slice(readsBefore)).toContainEqual(
      [undefined, 0, 400, "newest"],
    );

    // Then the list on screen pages on from where it ends.
    await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:600"));
    expect(commandMocks.listGridElements.mock.calls.slice(readsBefore)).toContainEqual(
      [undefined, 400, 200, "newest"],
    );
    expect(screen.getByTestId("grid-slugs").textContent).toBe(
      elements.map((item) => item.slug).join(","),
    );
  });

  describe("a next page that fails while the feed stands at its end (Д1.4)", () => {
    const elements = Array.from({ length: 1000 }, (_, index) => element(index + 1, `element-${index + 1}`));
    /// The feed's reads: the route's first page always answers; each next
    /// page is answered by `answerPage`, numbered from 1.
    function serveFeed(answerPage: (request: number, offset: number, limit: number) => Promise<GridSnapshot>) {
      let pageRequests = 0;
      commandMocks.listGridElements.mockImplementation(async (_tag, offset = 0, limit = 200, order) => {
        if (isSearchOverlayQuery(limit, order)) return gridSnapshot([]);
        if (offset === 0) return gridSnapshot(elements.slice(0, limit), elements.length, limit < elements.length);
        pageRequests += 1;
        return answerPage(pageRequests, offset, limit);
      });
      return { pageRequests: () => pageRequests };
    }
    const page = (offset: number, limit: number) => gridSnapshot(
      elements.slice(offset, offset + limit),
      elements.length,
      offset + limit < elements.length,
    );
    /// Simulated seconds, one at a time, so the feed renders between them.
    async function advanceSeconds(seconds: number) {
      for (let second = 0; second < seconds; second += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1_000);
        });
      }
    }

    it("asks again only on its own bounded retries, not as fast as the store answers", async () => {
      gridScroll.atEnd = true;
      // A loop that asks on every answer stops here, so the test ends either way.
      const LOOP_CAP = 50;
      const firstPage = deferred<GridSnapshot>();
      const feed = serveFeed((request) => {
        if (request === 1) return firstPage.promise;
        if (request > LOOP_CAP) return new Promise<GridSnapshot>(() => {});
        return Promise.reject(new Error("Page read failed"));
      });
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:200"));
      await waitFor(() => expect(feed.pageRequests()).toBe(1));

      vi.useFakeTimers();
      try {
        await act(async () => {
          firstPage.reject(new Error("Page read failed"));
          await vi.advanceTimersByTimeAsync(0);
        });
        await advanceSeconds(60);
        // The failed page and its three retries, 1, 4 and 15 s apart. The
        // feed's own requests at its end are refused meanwhile.
        expect(feed.pageRequests()).toBe(4);
        expect(screen.getByText("Page read failed")).toBeInTheDocument();
        expect(screen.getByTestId("grid")).toHaveTextContent("__all__:200");
      } finally {
        vi.useRealTimers();
      }
    });

    it("pages on once a retry reads the failed page", async () => {
      gridScroll.atEnd = true;
      const firstPage = deferred<GridSnapshot>();
      const feed = serveFeed((request, offset, limit) => {
        if (request === 1) return firstPage.promise;
        if (request === 2) return Promise.reject(new Error("Page read failed"));
        return Promise.resolve(page(offset, limit));
      });
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:200"));
      await waitFor(() => expect(feed.pageRequests()).toBe(1));

      vi.useFakeTimers();
      try {
        await act(async () => {
          firstPage.reject(new Error("Page read failed"));
          await vi.advanceTimersByTimeAsync(0);
        });
        // The first retry fails after 1 s, the second answers after 4 s more.
        await advanceSeconds(1);
        expect(feed.pageRequests()).toBe(2);
        expect(screen.getByTestId("grid")).toHaveTextContent("__all__:200");
        await advanceSeconds(4);
      } finally {
        vi.useRealTimers();
      }
      // The error is gone and the feed at its end pages on to the last element.
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:1000"));
      expect(screen.queryByText("Page read failed")).not.toBeInTheDocument();
      expect(feed.pageRequests()).toBe(6);
    });
  });

  describe("errors over a feed that shows elements (Д2.2)", () => {
    it.each([
      ["a failed feed re-read", "Feed read failed", "feed"],
      ["a failed collections read", "Collections read failed", "collections"],
    ])("keeps the elements and shows %s as a notice", async (_case, message, source) => {
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));

      if (source === "feed") {
        commandMocks.listGridElements.mockImplementation(async (_tag, _offset, limit, order) => {
          if (isSearchOverlayQuery(limit ?? 0, order)) return gridSnapshot([]);
          throw new Error(message);
        });
      } else {
        commandMocks.listTaxonomySnapshot.mockRejectedValue(new Error(message));
      }
      fireEvent(window, new CustomEvent("vault-sync-finished", {
        detail: { payload: { path: "/vault", indexed: 2, errors: 0, error: null } },
      }));

      const error = await screen.findByText(message);
      expect(error.closest("[data-notice-panel]")).not.toBeNull();
      expect(document.querySelector("[data-feed-error-element]")).toBeNull();
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
    });

    it("puts the error in the feed's place when the feed has nothing to show", async () => {
      commandMocks.listGridElements.mockImplementation(async (_tag, _offset, limit, order) => {
        if (isSearchOverlayQuery(limit ?? 0, order)) return gridSnapshot([]);
        throw new Error("Feed read failed");
      });
      render(
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
        </MemoryRouter>,
      );

      const error = await screen.findByText("Feed read failed");
      expect(error.closest("[data-feed-error-element]")).not.toBeNull();
      expect(document.querySelector("[data-notice-panel]")).toBeNull();
    });
  });

  it("keeps a failed index pass through successful reads until a pass finishes (Д2.4)", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
    fireEvent(window, new CustomEvent("vault-sync-finished", {
      detail: { payload: { path: "/vault", indexed: 0, errors: 1, error: "Index pass failed" } },
    }));
    expect(await screen.findByText("Index pass failed")).toBeInTheDocument();

    // The feed and the collections are read again, and both answer.
    const gridReads = commandMocks.listGridElements.mock.calls.length;
    const taxonomyReads = commandMocks.listTaxonomySnapshot.mock.calls.length;
    fireEvent(window, new CustomEvent("tab-refresh-requested", { detail: { payload: null } }));
    await waitFor(() => {
      expect(commandMocks.listGridElements.mock.calls.length).toBeGreaterThan(gridReads);
      expect(commandMocks.listTaxonomySnapshot.mock.calls.length).toBeGreaterThan(taxonomyReads);
    });
    await act(async () => {
      await Promise.all([
        ...commandMocks.listGridElements.mock.results.slice(gridReads).map((result) => result.value),
        ...commandMocks.listTaxonomySnapshot.mock.results.slice(taxonomyReads).map((result) => result.value),
      ]);
    });
    // A successful read is not a repaired index.
    expect(screen.getByText("Index pass failed")).toBeInTheDocument();

    fireEvent(window, new CustomEvent("vault-sync-finished", {
      detail: { payload: { path: "/vault", indexed: 2, errors: 0, error: null } },
    }));
    await waitFor(() => expect(screen.queryByText("Index pass failed")).not.toBeInTheDocument());
  });

  it("carries one opening notice from the notes to the previews (О13)", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
    const notices = () => document.querySelectorAll("[data-indexing-progress]");
    const send = (name: string, payload: object) => {
      fireEvent(window, new CustomEvent(name, { detail: { payload } }));
    };

    vi.useFakeTimers();
    try {
      send("vault-sync-progress", { path: "/vault", processed: 10, total: 643 });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(INDEXING_NOTICE_DELAY_MS);
      });
      expect(screen.getByText("Indexing “vault”")).toBeInTheDocument();

      // The preview pass is queued before the index pass reports its end,
      // so the element changes its title and never leaves the corner.
      send("derived-preview-queued", { path: "/vault" });
      send("vault-sync-finished", { path: "/vault", indexed: 643, errors: 0, error: null });
      expect(notices()).toHaveLength(1);
      expect(notices()[0]).toHaveAttribute("data-indexing-phase", "previews");
      expect(screen.queryByText("Indexing “vault”")).toBeNull();

      send("derived-preview-progress", { path: "/elsewhere", processed: 5, total: 9 });
      send("derived-preview-progress", { path: "/vault", processed: 120, total: 643 });
      expect(notices()).toHaveLength(1);
      expect(screen.getByText("120 / 643")).toBeInTheDocument();

      send("derived-preview-finished", { path: "/vault" });
      expect(notices()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["with elements", [element(1, "indexed-element")]],
    ["with no elements", []],
  ])("counts an empty feed as indexing until it is read again after the index, %s (В5.6)", async (_case, found) => {
    const reread = deferred<GridSnapshot>();
    let reads = 0;
    commandMocks.listGridElements.mockImplementation(async (_tag, _offset, limit, order) => {
      if (isSearchOverlayQuery(limit, order)) return gridSnapshot([]);
      reads += 1;
      return reads === 1 ? gridSnapshot([], 0, false, 1) : reread.promise;
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:0"));
    expect(screen.getByTestId("grid-indexing")).toHaveTextContent("true");

    fireEvent(window, new CustomEvent("vault-sync-finished", {
      detail: { payload: { path: "/vault", indexed: found.length, errors: 0, error: null } },
    }));
    // The feed is read again at once, not after the refresh debounce, and the
    // snapshot from before the index is not the final picture meanwhile.
    await waitFor(() => expect(reads).toBe(2));
    expect(screen.getByTestId("grid-indexing")).toHaveTextContent("true");

    await act(async () => {
      reread.resolve(gridSnapshot(found, found.length, false, 2));
      await reread.promise;
    });
    await waitFor(() => expect(screen.getByTestId("grid-indexing")).toHaveTextContent("false"));
    expect(screen.getByTestId("grid")).toHaveTextContent(`__all__:${found.length}`);
  });

  it("marks the first saved element once, and only in a space that never had one", async () => {
    const commands = await import("@/lib/commands");
    vi.mocked(commands.firstElementMarkerPending).mockResolvedValue(true);
    commandMocks.listGridElements.mockImplementation(async () => ({
      generation: 1,
      elements: [],
      total_elements: 0,
      has_more: false,
    }));

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(vi.mocked(commands.firstElementMarkerPending)).toHaveBeenCalled();
    });

    fireEvent(
      window,
      new CustomEvent("element:added", {
        detail: { payload: { slug: "Elements/First clip", tags: [], is_text: false } },
      }),
    );

    await waitFor(() => {
      expect(screen.getByText("This element is a file")).toBeInTheDocument();
    });
    expect(screen.getByText(/First clip\.md/)).toBeInTheDocument();
    expect(vi.mocked(commands.completeFirstElementMarker)).toHaveBeenCalledTimes(1);

    // A second add never re-raises it.
    fireEvent.click(screen.getByLabelText("Dismiss"));
    fireEvent(
      window,
      new CustomEvent("element:added", {
        detail: { payload: { slug: "Elements/Second clip", tags: [], is_text: false } },
      }),
    );
    await waitFor(() => {
      expect(screen.queryByText("This element is a file")).not.toBeInTheDocument();
    });
    expect(vi.mocked(commands.completeFirstElementMarker)).toHaveBeenCalledTimes(1);
  });

  it("bumps only the affected element's thumb version on thumb:updated without reloading the feed", async () => {
    commandMocks.listGridElements.mockImplementation(async () => ({
      generation: 1,
      elements: [element(1, "wide-clip")],
      total_elements: 1,
      has_more: false,
    }));

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:1");
    });
    expect(screen.getByTestId("grid-thumb-versions")).toHaveTextContent("wide-clip=0");

    const gridCallsBefore = commandMocks.listGridElements.mock.calls.length;

    // save_tile_poster / save_thumb rewrote the poster in place; the element row is
    // byte-identical, so a grid refetch would reconcile to a no-op for pixels
    // while streaming the scrolled range through IPC. Instead the affected element's
    // per-slug cache-buster is bumped so only that element refetches its thumbnail.
    fireEvent(
      window,
      new CustomEvent("thumb:updated", {
        detail: { payload: { slug: "wide-clip", is_text: false } },
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid-thumb-versions")).toHaveTextContent("wide-clip=1");
    });

    // Let the coalesced refresh window (2s) elapse — the grid is never refetched
    // for a thumb-only update.
    await new Promise((resolve) => setTimeout(resolve, 2200));
    expect(commandMocks.listGridElements.mock.calls.length).toBe(gridCallsBefore);
  });

  it("does not bump the thumb version or reload the feed for an element outside the current feed", async () => {
    commandMocks.listGridElements.mockImplementation(async () => ({
      generation: 1,
      elements: [element(1, "visible-element")],
      total_elements: 1,
      has_more: false,
    }));

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:1");
    });
    expect(screen.getByTestId("grid-thumb-versions")).toHaveTextContent("visible-element=0");

    const gridCallsBefore = commandMocks.listGridElements.mock.calls.length;

    fireEvent(
      window,
      new CustomEvent("thumb:updated", {
        detail: { payload: { slug: "off-screen-element", is_text: false } },
      }),
    );

    // Let the coalesced refresh window (2s) elapse — the feed must not reload
    // for an element it isn't currently showing, to keep the cold-start sweep cheap.
    await new Promise((resolve) => setTimeout(resolve, 2200));
    expect(commandMocks.listGridElements.mock.calls.length).toBe(gridCallsBefore);
    // The off-screen slug is not in the feed, so its version stays untouched.
    expect(screen.getByTestId("grid-thumb-versions")).toHaveTextContent("visible-element=0");
  });

  it("patches an article that initially had no picture without refetching the feed", async () => {
    const initial = element(1, "article");
    commandMocks.listGridElements.mockResolvedValue(gridSnapshot([initial, element(2, "unchanged")]));
    commandMocks.readFeedChanges.mockResolvedValue(feedPatchOf(
      [{ ...initial, preview_manifest: "ready-picture" }, element(2, "unchanged")], [1], null,
      { path: "/vault", generation: 2 },
    ));
    render(<MemoryRouter><AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
    const before = commandMocks.listGridElements.mock.calls.length;
    for (let i = 0; i < 10; i++) fireEvent(window, new CustomEvent("thumb:updated", {
      detail: { payload: { slug: "article", is_text: false } },
    }));
    await waitFor(() => expect(screen.getByTestId("grid-previews")).toHaveTextContent("article:ready-picture"));
    // Ten events for one element: one read of its row, by its id.
    expect(commandMocks.readFeedChanges).toHaveBeenCalledTimes(1);
    expect(commandMocks.readFeedChanges).toHaveBeenCalledWith("/vault", { kind: "everything" }, "newest", [1], null, "preview");
    expect(commandMocks.listGridElements).toHaveBeenCalledTimes(before);
    expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
  });

  // SPEC_THUMBNAILS.md, «Свои записи Mine»: a command that dropped the first
  // picture of an element rebuilds its tiles and then says `thumb:updated`. The
  // feed takes the element's new tile list from the index and a new version for
  // the tile addresses: the tiles are named by place, so the old address
  // would show the browser's copy of the dropped picture.
  // SPEC_ELEMENT_MERGE.md, «State Flow»: the tab that merged reads the elements
  // the merge named, the merged element and its elements, and not the feed: the
  // merged element is in, its elements are out.
  it("shows the merged element and not its elements once its merge is made", async () => {
    const alpha = element(1, "alpha-element");
    const beta = element(2, "beta-element");
    const gamma = element(3, "gamma-element");
    const merged = element(4, "alpha-element — merged");
    commandMocks.listGridElements.mockResolvedValue(gridSnapshot([alpha, beta, gamma], 3, false, 5));
    commandMocks.mergeElements.mockImplementation(async () => {
      commandMocks.shownFeed = { elements: [merged, gamma], generation: 9 };
      // The command's answer names the elements it wrote and removed, and its
      // own event tells that the merged element's picture is ready.
      noteOwnFeedChange([1, 2, 4]);
      fireEvent(window, new CustomEvent("thumb:updated", {
        detail: { payload: { slug: merged.slug, is_text: false } },
      }));
      return {
        element: indexedElement(4, merged.slug),
        merged_slug: merged.slug,
        removed_slugs: [alpha.slug, beta.slug],
        timing: { elements: 2, pictures: 0, steps: [] },
      };
    });
    render(<MemoryRouter><AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("grid-slugs")).toHaveTextContent(/^alpha-element,beta-element,gamma-element$/));

    fireEvent.click(screen.getByRole("button", { name: "Merge the first two elements" }));

    const feedReads = commandMocks.listGridElements.mock.calls.length;
    await waitFor(() => expect(commandMocks.mergeElements).toHaveBeenCalledWith(["alpha-element", "beta-element"]));
    await waitFor(() => expect(screen.getByTestId("grid-slugs")).toHaveTextContent(/^alpha-element — merged,gamma-element$/));
    expect(commandMocks.readFeedChanges).toHaveBeenCalledWith("/vault", { kind: "everything" }, "newest", [1, 2, 4], null, "own_command");
    expect(commandMocks.listGridElements.mock.calls.length).toBe(feedReads);
  });

  it("follows an element's new tile list when its pictures were rebuilt", async () => {
    const tiles = (...names: string[]) => JSON.stringify({
      kind: "composite",
      primary_preview_path: "Elements/Gallery.jpg",
      width: null,
      height: null,
      tiles: names.map((name, index) => ({
        source_path: `Media/${name}.jpg`,
        preview_path: `Elements/Gallery.preview-${index + 1}.jpg`,
        width: 96,
        height: 64,
        is_video: false,
        is_video_poster: false,
      })),
      overflow_count: 0,
    });
    const before = { ...element(1, "Elements/Gallery"), preview_manifest: tiles("image 1", "image 2") };
    const after = { ...before, preview_manifest: tiles("image 2", "image 3") };
    commandMocks.listGridElements.mockResolvedValue(gridSnapshot([before]));
    commandMocks.readFeedChanges.mockResolvedValue(feedPatchOf([after], [1], null, { path: "/vault", generation: 2 }));
    render(<MemoryRouter><AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("grid-previews")).toHaveTextContent("Media/image 1.jpg"));
    expect(screen.getByTestId("grid-thumb-versions")).toHaveTextContent("Elements/Gallery=0");

    fireEvent(window, new CustomEvent("thumb:updated", {
      detail: { payload: { path: "/vault", slug: "Elements/Gallery", is_text: false } },
    }));

    await waitFor(() => {
      expect(screen.getByTestId("grid-previews")).toHaveTextContent(`Elements/Gallery:${after.preview_manifest}:0`);
      expect(screen.getByTestId("grid-thumb-versions")).toHaveTextContent("Elements/Gallery=1");
    });
    expect(screen.getByTestId("grid-previews")).not.toHaveTextContent("Media/image 1.jpg");
    expect(commandMocks.readFeedChanges).toHaveBeenCalledWith("/vault", { kind: "everything" }, "newest", [1], null, "preview");
  });

  it("reads again a new element whose preview landed while the feed read was in flight", async () => {
    // The preview landed before the feed held the element, and the feed then
    // applied the element as read before the preview existed: without a second
    // read it would keep its provisional shape.
    const existing = element(1, "existing");
    commandMocks.listGridElements.mockResolvedValue(gridSnapshot([existing]));
    render(<MemoryRouter><AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:1"));

    let finishRead!: (value: GridSnapshot) => void;
    commandMocks.listGridElements.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
    fireEvent(window, new CustomEvent("vault-changed", { detail: { payload: { path: "/vault" } } }));
    await waitFor(() => expect(finishRead).toBeDefined(), { timeout: 3000 });

    const restored = element(2, "restored-video");
    fireEvent(window, new CustomEvent("thumb:updated", {
      detail: { payload: { path: "/vault", slug: "restored-video", is_text: false } },
    }));
    commandMocks.readFeedChanges.mockResolvedValue(feedPatchOf(
      [existing, { ...restored, preview_manifest: "square-poster", width: 1080, height: 1080 }], [2], null,
      { path: "/vault", generation: 3 },
    ));
    await act(async () => finishRead(gridSnapshot([existing, restored], 2, false, 2)));

    await waitFor(() => expect(screen.getByTestId("grid-previews")).toHaveTextContent("restored-video:square-poster:1080"));
    expect(commandMocks.readFeedChanges).toHaveBeenCalledWith("/vault", { kind: "everything" }, "newest", [2], null, "preview");
  });

  it("ignores preview rows from another space or an older revision", async () => {
    const initial = element(1, "article");
    commandMocks.listGridElements.mockResolvedValue(gridSnapshot([initial], 1, false, 5));
    commandMocks.readFeedChanges
      .mockResolvedValueOnce(feedPatchOf([{ ...initial, preview_manifest: "wrong-space" }], [1], null, { path: "/other", generation: 9 }))
      .mockResolvedValueOnce(feedPatchOf([{ ...initial, preview_manifest: "old" }], [1], null, { path: "/vault", generation: 4 }));
    render(<MemoryRouter><AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:1"));
    for (let i = 1; i <= 2; i++) {
      fireEvent(window, new CustomEvent("thumb:updated", { detail: { payload: { slug: "article", is_text: false } } }));
      await waitFor(() => expect(commandMocks.readFeedChanges).toHaveBeenCalledTimes(i));
    }
    // An answer older than the list is not put into it: the feed is read in
    // full instead, and still shows the element as the index holds it.
    await waitFor(() => expect(commandMocks.listGridElements.mock.calls.length).toBeGreaterThan(1));
    expect(screen.getByTestId("grid-previews")).toHaveTextContent("article:none");
  });

  // The reads of the list go one at a time (SPEC_FRONTEND.md, «Обновление
  // ленты»): a preview that became ready while a full read is out is read
  // after that read, so the older full answer never lands over it.
  it("reads a preview that became ready during a full read after that read", async () => {
    const initial = element(1, "article");
    commandMocks.listGridElements.mockResolvedValue(gridSnapshot([initial]));
    render(<MemoryRouter><AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:1"));
    let resolve!: (value: GridSnapshot) => void;
    commandMocks.listGridElements.mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    fireEvent(window, new CustomEvent("vault-changed", { detail: { payload: { path: "/vault" } } }));
    await waitFor(() => expect(resolve).toBeDefined(), { timeout: 3000 });
    commandMocks.readFeedChanges.mockResolvedValue(feedPatchOf(
      [{ ...initial, preview_manifest: "new-preview" }, element(2, "added")], [1], null,
      { path: "/vault", generation: 3 },
    ));
    fireEvent(window, new CustomEvent("thumb:updated", { detail: { payload: { path: "/vault", slug: "article", is_text: false } } }));
    // The full read is out: the element's row waits for it.
    await act(async () => { await new Promise((wait) => setTimeout(wait, 100)); });
    expect(commandMocks.readFeedChanges).not.toHaveBeenCalled();
    await act(async () => resolve(gridSnapshot([initial, element(2, "added")], 2, false, 2)));
    await waitFor(() => expect(screen.getByTestId("grid-previews")).toHaveTextContent("new-preview"));
    expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2");
  });

  it("ignores foreign preview events and avoids a full reload for preview-only reports", async () => {
    commandMocks.listGridElements.mockResolvedValue(gridSnapshot([element(1, "article")]));
    render(<MemoryRouter><AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:1"));
    const before = commandMocks.listGridElements.mock.calls.length;
    fireEvent(window, new CustomEvent("thumb:updated", { detail: { payload: { path: "/other", slug: "article", is_text: false } } }));
    fireEvent(window, new CustomEvent("vault-changed", { detail: { payload: { path: "/vault", preview_only: true } } }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 2100)); });
    expect(commandMocks.readFeedChanges).not.toHaveBeenCalled();
    expect(commandMocks.listGridElements).toHaveBeenCalledTimes(before);
    expect(screen.getByTestId("grid-thumb-versions")).toHaveTextContent("article=0");
  });

  it("refreshes a loaded image once when thumb readiness supplies missing geometry", async () => {
    const initial = {
      ...element(1, "new-image"),
      element_kind: "media" as const,
      media_file: "new-image.jpg",
      body: "",
    };
    const ready = {
      ...initial,
      width: 1586,
      height: 600,
      media_dimensions: "{\"new-image.jpg\":[1586,600]}",
    };
    commandMocks.readFeedChanges.mockResolvedValue(feedPatchOf([ready], [1], null, { path: "/vault", generation: 10 }));
    let gridRequest = 0;
    commandMocks.listGridElements.mockImplementation(async () => {
      const current = gridRequest === 0 ? initial : ready;
      gridRequest += 1;
      return {
        generation: gridRequest,
        elements: [current],
        total_elements: 1,
        has_more: false,
      };
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("grid")).toHaveTextContent("__all__:1");
    });
    const gridCallsBefore = commandMocks.listGridElements.mock.calls.length;

    fireEvent(
      window,
      new CustomEvent("thumb:updated", {
        detail: { payload: { slug: "new-image", is_text: false } },
      }),
    );

    await waitFor(() => {
      expect(commandMocks.readFeedChanges).toHaveBeenCalledWith("/vault", { kind: "everything" }, "newest", [1], null, "preview");
      expect(commandMocks.listGridElements.mock.calls.length).toBe(gridCallsBefore);
      expect(screen.getByTestId("grid-previews")).toHaveTextContent("1586");
      expect(screen.getByTestId("grid-thumb-versions")).toHaveTextContent(
        "new-image=1",
      );
    });
  });

  describe("as one tab among many (SPEC_TABS.md)", () => {
    const send = (name: string, payload: unknown = null) => {
      fireEvent(window, new CustomEvent(name, { detail: { payload } }));
    };
    const tabView = (overrides: Partial<TabView> = {}): TabView => ({
      location: { kind: "everything" },
      mode: "grid",
      open_element: null,
      scroll_anchor: null,
      collection_filter: "",
      ...overrides,
    });
    const bootstrap = (overrides: Partial<TabBootstrap> = {}): TabBootstrap => ({
      tab_id: "a".repeat(32),
      window_id: "b".repeat(32),
      space: { kind: "space", vault_id: "vault-id" },
      view: tabView(),
      sidebar: { width_px: 360, collapsed: false },
      lead: true,
      fresh_start: false,
      ...overrides,
    });
    // Only for what must not happen: a whole interval passes with nothing
    // reported. What must happen is waited for as a condition.
    const waitReportInterval = () => act(async () => {
      await new Promise((resolve) => setTimeout(resolve, TAB_VIEW_REPORT_DEBOUNCE_MS + 60));
    });
    // The tab reads its place two frames after the effects of a render
    // (В81). Frame callbacks run in the order they were asked for, so once two
    // frames asked for now have run, a read asked for by effects that already
    // ran has run too. A move made inside `act` runs all its renders and
    // effects before `act` returns.
    const afterPlaceRead = () => act(async () => {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
    });
    const renderTab = (props: Partial<Parameters<typeof AppWithVault>[0]> = {}, entry = "/") => render(
      <MemoryRouter initialEntries={[entry]}>
        <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} tabPage {...props} />
      </MemoryRouter>,
    );

    it("returns to its place, mode, element, link mode and filter, read first (В40, В78)", async () => {
      const view = tabView({
        location: { kind: "collection", tag: "alpha" },
        open_element: { slug: "alpha-element", title: "alpha-element" },
        collection_filter: "al",
      });
      const onRestored = vi.fn();
      renderTab({ restore: { path: "/vault", view, saved: view }, onRestored });

      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1"));
      // The restored collection is the first route read, not Everything.
      const feedReads = commandMocks.listGridElements.mock.calls
        .filter(([, , limit, order]) => !isSearchOverlayQuery(limit ?? 0, order));
      expect(feedReads[0]?.[0]).toBe("alpha");
      await waitFor(() => expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element"));
      // The saved link mode no longer filters anything: the switch left every
      // mode (03.10.2026), and the element reopens with every collection listed.
      expect(document.querySelector("[data-detail-link-mode-tabs]")).toBeNull();
      expect(screen.getByRole("textbox", { name: "Find or create collection" })).toHaveValue("al");
      await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1));

      // The backend already holds this view: nothing to report.
      await waitReportInterval();
      expect(commandMocks.reportTabView).not.toHaveBeenCalled();
    });

    it("keeps the restored element open when its place reaches the route after the space opened (В40, ⌘-click)", async () => {
      // The router hears the tab's own navigation in a transition, and in a
      // new tab of an open window it landed after the space was open: the
      // element came back over Everything and closed when the restored place
      // reached the route (user's report of 02.12.2026). This router holds
      // the place's navigation until the test lets it land.
      let held: (() => void) | null = null;
      let holding = true;
      function LateRouter({ children }: { children: ReactNode }) {
        const [location, setLocation] = useState("/");
        const navigator = useMemo<Navigator>(() => {
          const go = (to: To) => {
            const land = () => setLocation(typeof to === "string" ? to : createPath(to));
            if (holding) held = land;
            else land();
          };
          return {
            createHref: (to) => (typeof to === "string" ? to : createPath(to)),
            go: () => {},
            push: go,
            replace: go,
          };
        }, []);
        return <Router location={location} navigator={navigator}>{children}</Router>;
      }
      const view = tabView({
        location: { kind: "collection", tag: "alpha" },
        open_element: { slug: "alpha-element", title: "alpha-element" },
      });
      render(
        <LateRouter>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} tabPage restore={{ path: "/vault", view, saved: view }} />
        </LateRouter>,
      );
      await waitFor(() => expect(commandMocks.openVault).toHaveBeenCalled());
      // Long enough for the space's first reads and the element's read.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
      holding = false;
      act(() => held?.());

      await waitFor(() => expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element"));
      await waitReportInterval();
      expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element");
      // The feed read the restored place first, not Everything.
      const feedReads = commandMocks.listGridElements.mock.calls
        .filter(([, , limit, order]) => !isSearchOverlayQuery(limit ?? 0, order));
      expect(feedReads[0]?.[0]).toBe("alpha");
    });

    it("a query kept across a reload: ArrowLeft lands on the top visible row, the query intact", async () => {
      const view = tabView({ location: { kind: "collection", tag: "alpha" }, collection_filter: "be" });
      renderTab({ restore: { path: "/vault", view, saved: view } });
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1"));
      fireEvent.click(screen.getByRole("button", { name: "Reach the feed's left edge" }));
      expect(document.querySelector("[data-sidebar-mock]")).toHaveAttribute("data-sidebar-mock-keyboard-row", "tag:beta");
      expect(screen.getByRole("textbox", { name: "Find or create collection" })).toHaveValue("be");
    });

    it("restores Graph as the tab's mode", async () => {
      const view = tabView({ mode: "graph" });
      renderTab({ restore: { path: "/vault", view, saved: view } });
      expect(await screen.findByTestId("graph-view")).toHaveTextContent("__all__");
    });

    it("goes to Everything and leaves the element closed when they are gone, and reports it (В18)", async () => {
      commandMocks.getElement.mockImplementation(async (slug: string) => (
        slug === "gone-element" ? null : indexedElement(1, slug, slug)
      ));
      const view = tabView({
        location: { kind: "collection", tag: "gone" },
        open_element: { slug: "gone-element", title: "Gone element" },
        scroll_anchor: { slug: "gone-element", offset_px: 40 },
      });
      const onRestored = vi.fn();
      renderTab({ restore: { path: "/vault", view, saved: view }, onRestored });

      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
      await waitFor(() => expect(onRestored).toHaveBeenCalled());
      expect(screen.queryByTestId("detail-title")).toBeNull();
      expect(screen.getByTestId("grid-scroll-restore")).toHaveTextContent("none");

      await waitFor(() => {
        expect(commandMocks.reportTabView).toHaveBeenCalledWith(tabView());
      }, { timeout: 2000 });
    });

    it("reports the element it started with once it is drawn, or cannot be read, and once (SPEC_DRAG_ACTIONS.md, ДП21)", async () => {
      const open = tabView({ open_element: { slug: "alpha-element", title: "alpha-element" } });
      const shown: boolean[] = [];
      commandMocks.tabElementPainted.mockImplementation(async () => {
        shown.push(screen.queryByTestId("detail-title") !== null);
      });
      const drawn = renderTab({ restore: { path: "/vault", view: open, saved: open } });
      await waitFor(() => expect(shown).toEqual([true]));
      await waitReportInterval();
      expect(shown).toEqual([true]);
      drawn.unmount();

      commandMocks.getElement.mockResolvedValue(null);
      renderTab({ restore: { path: "/vault", view: open, saved: open } });
      await waitFor(() => expect(shown).toEqual([true, false]));
    });

    it("hands the feed its scroll anchor once the element is loaded, and keeps it in memory until then", async () => {
      const view = tabView({ scroll_anchor: { slug: "beta-element", offset_px: 120 } });
      renderTab({ restore: { path: "/vault", view, saved: tabView() } });

      await waitFor(() => {
        expect(screen.getByTestId("grid-scroll-restore")).toHaveTextContent("beta-element:120");
      });
      // Reported while still on its way back: the tab remembers the anchor.
      await waitFor(() => {
        expect(commandMocks.reportTabView).toHaveBeenLastCalledWith(view);
      }, { timeout: 2000 });

      fireEvent.click(screen.getByRole("button", { name: "Finish scroll restore" }));
      expect(screen.getByTestId("grid-scroll-restore")).toHaveTextContent("none");
    });

    it("reads further pages until the scroll anchor's element is in the feed", async () => {
      const firstPage = Array.from({ length: 200 }, (_, index) => element(index + 1, `element-${index}`));
      const deep = element(500, "deep-element");
      commandMocks.listGridElements.mockImplementation(async (_tag, offset = 0, limit = 200, order) => {
        if (isSearchOverlayQuery(limit, order)) return gridSnapshot([]);
        return offset === 0
          ? gridSnapshot(firstPage, 201, true)
          : gridSnapshot([deep], 201, false);
      });
      const view = tabView({ scroll_anchor: { slug: "deep-element", offset_px: 8 } });
      renderTab({ restore: { path: "/vault", view, saved: view } });

      await waitFor(() => {
        expect(screen.getByTestId("grid-scroll-restore")).toHaveTextContent("deep-element:8");
      });
      expect(commandMocks.listGridElements.mock.calls.some(([, offset]) => offset === 200)).toBe(true);
    });

    it("reports its memory at most once per interval, and at once when hidden (В31)", async () => {
      renderTab();
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
      // A tab that opened a space anew tells the backend what it shows.
      await waitFor(() => expect(commandMocks.reportTabView).toHaveBeenCalledWith(tabView()));
      commandMocks.reportTabView.mockClear();

      fireEvent.click(screen.getByRole("button", { name: "Scroll feed" }));
      fireEvent.change(screen.getByRole("textbox", { name: "Find or create collection" }), { target: { value: "be" } });
      fireEvent.keyDown(window, { key: "Tab" });
      expect(commandMocks.reportTabView).not.toHaveBeenCalled();

      await waitFor(() => expect(commandMocks.reportTabView).toHaveBeenCalledTimes(1), {
        timeout: TAB_VIEW_REPORT_DEBOUNCE_MS * 4,
      });
      expect(commandMocks.reportTabView).toHaveBeenLastCalledWith(tabView({
        mode: "graph",
        collection_filter: "be",
        scroll_anchor: { slug: "beta-element", offset_px: 12 },
      }));

      fireEvent.keyDown(window, { key: "Tab" });
      send("tab-visibility-changed", { visible: false });
      expect(commandMocks.reportTabView).toHaveBeenCalledTimes(2);
      expect(commandMocks.reportTabView).toHaveBeenLastCalledWith(tabView({
        collection_filter: "be",
        scroll_anchor: { slug: "beta-element", offset_px: 12 },
      }));
    });

    it("reports nothing on a page that is not a tab", async () => {
      renderTab({ tabPage: false });
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
      fireEvent.keyDown(window, { key: "Tab" });
      await waitReportInterval();
      expect(commandMocks.reportTabView).not.toHaveBeenCalled();
    });

    it("follows a collection and an element renamed in another tab, the element staying open (В18)", async () => {
      renderTab({}, "/channel/alpha");
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1"));
      fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
      await waitFor(() => expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element"));

      send("vault-changed", {
        path: "/vault",
        renames: [
          { kind: "collection", from: "alpha", to: "alpha two" },
          { kind: "element", from: "alpha-element", to: "alpha-renamed" },
        ],
      });

      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha two:"));
      await waitFor(() => {
        expect(screen.getByRole("dialog", { name: "alpha-renamed.md" })).toBeInTheDocument();
      });
    });

    it("closes an open element another tab deleted, and leaves a collection that is gone (В18)", async () => {
      renderTab({}, "/channel/alpha");
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1"));
      fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
      await waitFor(() => expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element"));

      commandMocks.getElement.mockResolvedValue(null);
      send("vault-changed", { path: "/vault", renames: [] });
      await waitFor(() => expect(screen.queryByTestId("detail-title")).toBeNull());

      commandMocks.listTaxonomySnapshot.mockResolvedValue({
        generation: 2,
        tags: [{ tag: "beta", count: 1 }],
        channels: [],
        total_elements: 2,
        memberships: [],
      });
      send("vault-changed", { path: "/vault", renames: [] });
      // The collections are read again at once when the index pass lands.
      send("vault-sync-finished", { path: "/vault", indexed: 2, errors: 0, error: null });
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:"));
    });

    // The news of a change another tab made is a committed change: the tab
    // reads it at once, not after the debounce kept for bursts of outside
    // writes (SPEC_TABS.md, В15). Before 10.11.2026 it waited 2 s, and a tab
    // that was hidden then went on showing the merged elements: a hidden page
    // runs no timers (В19).
    describe("following a merge another tab made", () => {
      const alpha = element(1, "alpha-element");
      const beta = element(2, "beta-element");
      const merged = element(4, "alpha-element — merged");
      let mergedYet = false;
      beforeEach(() => {
        mergedYet = false;
        commandMocks.listGridElements.mockImplementation(async () => (
          mergedYet ? gridSnapshot([merged], 1, false, 9) : gridSnapshot([alpha, beta], 2, false, 5)
        ));
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it("shows the merged element and not its elements at once", async () => {
        renderTab();
        await waitFor(() => expect(screen.getByTestId("grid-slugs")).toHaveTextContent(/^alpha-element,beta-element$/));
        vi.useFakeTimers();

        mergedYet = true;
        await act(async () => {
          send("vault-changed", { path: "/vault", renames: [] });
          await vi.advanceTimersByTimeAsync(0);
        });

        expect(screen.getByTestId("grid-slugs")).toHaveTextContent(/^alpha-element — merged$/);
      });

      it("reads news that keeps coming once per burst debounce", async () => {
        renderTab();
        await waitFor(() => expect(screen.getByTestId("grid-slugs")).toHaveTextContent(/^alpha-element,beta-element$/));
        vi.useFakeTimers();
        const reads = () => commandMocks.listGridElements.mock.calls.length;

        const before = reads();
        await act(async () => {
          send("vault-changed", { path: "/vault", renames: [] });
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(reads()).toBe(before + 1);

        // The watcher's news through a long sync, every 300 ms.
        for (let news = 0; news < 5; news += 1) {
          await act(async () => {
            send("vault-changed", { path: "/vault", renames: [] });
            await vi.advanceTimersByTimeAsync(300);
          });
        }
        expect(reads()).toBe(before + 1);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2000);
        });
        expect(reads()).toBe(before + 2);
      });

      it("shows it the moment the tab is shown when the merge came while it was hidden", async () => {
        renderTab();
        await waitFor(() => expect(screen.getByTestId("grid-slugs")).toHaveTextContent(/^alpha-element,beta-element$/));
        vi.useFakeTimers();
        send("tab-visibility-changed", { visible: false });
        mergedYet = true;
        // Hidden: the page's timers wait, so no time passes for it here.
        send("vault-changed", { path: "/vault", renames: [] });

        await act(async () => {
          send("tab-visibility-changed", { visible: true });
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
        });

        expect(screen.getByTestId("grid-slugs")).toHaveTextContent(/^alpha-element — merged$/);
      });
    });

    describe("elements dragged between windows (SPEC_DRAG_ACTIONS.md, ДП12, ДП13)", () => {
      const over = (point: { x: number; y: number } | null, extra: Record<string, unknown> = {}) => (
        act(async () => {
          send("element-drag-over", { point, copy: false, connected: [], ...extra });
        })
      );
      const drop = (extra: Record<string, unknown> = {}) => (
        act(async () => {
          send("element-drag-drop", { point: { x: 5, y: 5 }, slugs: ["gamma-element"], from_vault: null, connected: [], ...extra });
        })
      );
      const said = () => commandMocks.reportElementAction.mock.calls.map(([, action]) => action);
      const rowOf = (tag: string) => document.querySelector(`[data-sidebar-row-key="tag:${tag}"]`)!;
      const feed = () => document.querySelector<HTMLElement>("[data-open-collection-drop]")!;
      /// On the open collection's feed; jsdom lays nothing out.
      const ON_FEED = { x: 600, y: 400 };
      let found: Element[] = [];

      beforeEach(async () => {
        found = [];
        Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => found });
        sidebarMockState.thumbnails = [{ tag: "alpha", slug: "gamma-element" }];
        renderTab({}, "/channel/beta");
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("beta:1"));
        feed().getBoundingClientRect = () => new DOMRect(300, 64, 900, 736);
      });
      afterEach(() => {
        Reflect.deleteProperty(document, "elementsFromPoint");
      });

      it("answers for another window's elements as they move over it, only as the answer changes, and anew once they are back", async () => {
        await over({ x: 5, y: 5 });
        await over({ x: 6, y: 5 });
        found = [rowOf("beta")];
        await over({ x: 7, y: 5 });
        await over({ x: 7, y: 5 }, { connected: ["beta"] });
        await over({ x: 7, y: 5 }, { copy: true });
        await over(null);
        await over({ x: 7, y: 5 }, { copy: true });
        found = [];
        await over(ON_FEED);
        expect(said()).toEqual(["open_in_new_window", "connect", "connected", "copy_to_space", "copy_to_space", "connect"]);
        const seqs = commandMocks.reportElementAction.mock.calls.map(([seq]) => seq);
        expect(seqs).toEqual([...new Set(seqs)].sort((a, b) => a - b));
      });

      it("answers anew when the list moves under elements at rest (ДП12)", async () => {
        found = [rowOf("beta")];
        await over({ x: 5, y: 5 }, { connected: ["beta"] });
        found = [rowOf("alpha")];
        await act(async () => {
          window.dispatchEvent(new Event("scroll"));
        });
        await over(null);
        window.dispatchEvent(new Event("scroll"));
        expect(said()).toEqual(["connected", "connect"]);
      });

      it("does with their drop what it answered", async () => {
        await drop();
        expect(commandMocks.openDroppedElements).toHaveBeenCalledTimes(1);
        found = [rowOf("beta")];
        await drop({ connected: ["beta"] });
        expect(commandMocks.addTag).not.toHaveBeenCalled();
        await drop();
        expect(commandMocks.addTag).toHaveBeenCalledWith("gamma-element", "beta");
        await drop({ from_vault: "other" });
        expect(commandMocks.copyElementsHere).toHaveBeenCalledWith("other", ["gamma-element"], "beta");
        found = [];
        await drop({ from_vault: "other" });
        expect(commandMocks.copyElementsHere).toHaveBeenLastCalledWith("other", ["gamma-element"], null);
        // The open collection's feed takes them as its row does (ПК4).
        await drop({ point: ON_FEED });
        expect(commandMocks.addTag).toHaveBeenCalledTimes(2);
        expect(commandMocks.addTag).toHaveBeenLastCalledWith("gamma-element", "beta");
        expect(commandMocks.openDroppedElements).toHaveBeenCalledTimes(1);
      });

      it("names the row they go into, keeps it bright until they are gone, and names none elsewhere (ДП22, ДП25)", async () => {
        const lit = () => document.querySelector<HTMLElement>("[data-sidebar-mock]")!.dataset.sidebarMockLit ?? null;
        const places = () => commandMocks.elementDropLands.mock.calls.map(([into]) => into);
        const beta = rowOf("beta");
        beta.getBoundingClientRect = () => new DOMRect(0, 120, 288, 40);
        found = [beta];
        await over({ x: 5, y: 5 });
        vi.useFakeTimers();
        try {
          await drop();
          expect(places()).toEqual([{ x: 0, y: 120, width: 288, height: 40 }]);
          // It connects without waiting for the way there.
          expect(commandMocks.addTag).toHaveBeenCalledWith("gamma-element", "beta");
          await act(async () => vi.advanceTimersByTime(250));
          expect(lit()).toBe("tag:beta");
          await act(async () => vi.advanceTimersByTime(6));
          expect(lit()).toBeNull();
        } finally {
          vi.useRealTimers();
        }
        await drop({ connected: ["beta"] });
        found = [];
        await drop({ point: ON_FEED });
        expect(places().slice(1)).toEqual([null, null]);
        // A new window is told by its own word alone.
        await drop();
        expect(places()).toHaveLength(3);
        expect(commandMocks.openDroppedElements).toHaveBeenCalledTimes(1);
      });

      it("tells other windows what holds its element, and leaves it to the outside window to draw (ДП2, ДП12, ПК2)", async () => {
        // A thumbnail of alpha's row, its element in beta too.
        commandMocks.getElement.mockImplementation(async (slug: string) => ({ ...indexedElement(7, slug), tags: ["alpha", "beta"] }));
        const thumbnail = document.querySelector('[data-sidebar-mock-thumbnail="gamma-element"]')!;
        fireEvent.pointerDown(thumbnail, { isPrimary: true, button: 0, clientX: 10, clientY: 10 });
        fireEvent.pointerMove(document, { isPrimary: true, clientX: 30, clientY: 10 });
        await waitFor(() => {
          expect(commandMocks.updateElementDrag.mock.calls.at(-1)?.[1]).toMatchObject({ connected: ["alpha", "beta"] });
        });
        fireEvent.pointerMove(document, { isPrimary: true, clientX: ON_FEED.x, clientY: ON_FEED.y });
        await waitFor(() => expect(said().at(-1)).toBe("connected"));
        found = [rowOf("alpha")];
        fireEvent.pointerMove(document, { isPrimary: true, clientX: 100, clientY: 100 });
        await waitFor(() => expect(said().at(-1)).toBeNull());
        await act(async () => {
          send("element-drag-view", { seq: commandMocks.beginElementDrag.mock.calls.at(-1)?.[0], outside: true });
        });
        expect(document.querySelector("[data-drag-view]")).toHaveStyle({ visibility: "hidden" });
        fireEvent.pointerUp(document, { isPrimary: true, clientX: 100, clientY: 100 });
        // dnd-kit lets go of the document's clicks 50 ms after.
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 51));
        });
      });
    });

    it("steps back and forward through its places when the tab bar asks (В81)", async () => {
      commandMocks.getElement.mockImplementation(async (slug: string) => indexedElement(1, slug, slug));
      renderTab({}, "/channel/alpha");
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1"));
      await waitFor(() => expect(commandMocks.reportTabHistory).toHaveBeenLastCalledWith(false, false));

      fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
      await waitFor(() => expect(commandMocks.reportTabHistory).toHaveBeenLastCalledWith(true, false));
      await act(async () => {
        send("tab-go-everything");
      });
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
      expect(screen.queryByTestId("detail-title")).toBeNull();
      // Everything is in the history now; its directions are the same as
      // before, so nothing new is reported.
      await afterPlaceRead();
      expect(commandMocks.reportTabHistory).toHaveBeenLastCalledWith(true, false);

      // Back to the element over its collection, not to the collection alone.
      send("tab-history-go", { forward: false });
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1"));
      await waitFor(() => expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element"));
      await waitFor(() => expect(commandMocks.reportTabHistory).toHaveBeenLastCalledWith(true, true));

      send("tab-history-go", { forward: false });
      await waitFor(() => expect(screen.queryByTestId("detail-title")).toBeNull());
      await waitFor(() => expect(commandMocks.reportTabHistory).toHaveBeenLastCalledWith(false, true));

      send("tab-history-go", { forward: true });
      await waitFor(() => expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element"));
      await waitFor(() => expect(commandMocks.reportTabHistory).toHaveBeenLastCalledWith(true, true));
    });

    it("settles a step once its route lands, not over the old route with the step's element (В81)", async () => {
      commandMocks.getElement.mockImplementation(async (slug: string) => indexedElement(1, slug, slug));
      renderTab({}, "/channel/alpha");
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1"));
      await waitFor(() => expect(commandMocks.reportTabHistory).toHaveBeenLastCalledWith(false, false));
      fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
      await waitFor(() => expect(commandMocks.reportTabHistory).toHaveBeenLastCalledWith(true, false));
      await act(async () => {
        send("tab-go-everything");
      });
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
      await afterPlaceRead();

      // Frames come before the step's route is drawn: the element the step opens
      // commits at once, and the route it asked for lands in a transition
      // that a busy page draws frames later. Here every frame comes as soon
      // as it is asked for.
      let nextFrame = 0;
      const cancelledFrames = new Set<number>();
      const requestFrame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
        nextFrame += 1;
        const id = nextFrame;
        queueMicrotask(() => {
          if (!cancelledFrames.has(id)) callback(performance.now());
        });
        return id;
      });
      const cancelFrame = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
        cancelledFrames.add(id);
      });
      try {
        send("tab-history-go", { forward: false });
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1"));
        await waitFor(() => expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element"));
      } finally {
        requestFrame.mockRestore();
        cancelFrame.mockRestore();
      }
      await afterPlaceRead();
      expect(commandMocks.reportTabHistory).toHaveBeenLastCalledWith(true, true);

      // One step back is the collection alone, not Everything with the element.
      send("tab-history-go", { forward: false });
      await waitFor(() => expect(screen.queryByTestId("detail-title")).toBeNull());
      expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1");
      await waitFor(() => expect(commandMocks.reportTabHistory).toHaveBeenLastCalledWith(false, true));
    });

    it("steps back from an author's feed to the element it opened from (SPEC_ELEMENT_ASSOCIATIONS.md)", async () => {
      commandMocks.getElement.mockImplementation(async (slug: string) => indexedElement(1, slug, slug));
      renderTab({}, "/channel/alpha");
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1"));
      await waitFor(() => expect(commandMocks.reportTabHistory).toHaveBeenLastCalledWith(false, false));
      fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
      await waitFor(() => expect(commandMocks.reportTabHistory).toHaveBeenLastCalledWith(true, false));
      // The element's page is a lazily loaded module: the place is recorded
      // before it shows, and its first load can outlast the default wait on
      // a busy run.
      await waitFor(
        () => expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element"),
        { timeout: 5000 },
      );

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Open author feed" }));
      });
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("author @kotecinho:"));
      expect(screen.queryByTestId("detail-title")).toBeNull();
      // The tab remembers the author's feed as its place.
      await waitFor(() => {
        expect(commandMocks.reportTabView).toHaveBeenLastCalledWith(expect.objectContaining({
          location: { kind: "author", author: "@kotecinho" },
          open_element: null,
        }));
      }, { timeout: TAB_VIEW_REPORT_DEBOUNCE_MS * 8 });
      // The author's feed is in the history.
      await afterPlaceRead();

      send("tab-history-go", { forward: false });
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1"));
      await waitFor(() => expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element"));
      await waitFor(() => expect(commandMocks.reportTabHistory).toHaveBeenLastCalledWith(true, true));
    });

    it("returns to an author's feed, a grid even when the tab's mode is Graph", async () => {
      const view = tabView({ location: { kind: "author", author: "@kotecinho" }, mode: "graph" });
      renderTab({ restore: { path: "/vault", view, saved: view } });
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("author @kotecinho:"));
      expect(screen.queryByTestId("graph-view")).toBeNull();
      expect(commandMocks.gridPlaces[0]).toEqual({ kind: "author", author: "@kotecinho" });
    });

    it("labels its tab with the open element's title (В47)", async () => {
      renderTab({}, "/channel/alpha");
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1"));
      fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
      await waitFor(() => {
        expect(commandMocks.reportTabView).toHaveBeenLastCalledWith(expect.objectContaining({
          open_element: expect.objectContaining({ slug: "alpha-element", title: "alpha-element" }),
        }));
      }, { timeout: 2000 });
    });

    it("goes to Everything with nothing open when the space is opened from outside (В72)", async () => {
      renderTab({}, "/channel/alpha");
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1"));
      fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
      await waitFor(() => expect(screen.getByTestId("detail-title")).toBeInTheDocument());

      send("tab-go-everything");

      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
      expect(screen.queryByTestId("detail-title")).toBeNull();
    });

    it("keeps the space's notices and preview work to its lead tab (В19)", async () => {
      const commands = await import("@/lib/commands");
      vi.mocked(commands.firstElementMarkerPending).mockResolvedValue(true);
      commandMocks.listGridElements.mockImplementation(async () => gridSnapshot([]));
      const view = (lead: boolean) => (
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} tabPage lead={lead} />
        </MemoryRouter>
      );
      const { rerender } = render(view(false));
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:0"));
      expect(vi.mocked(useThumbnailUpgrade)).toHaveBeenLastCalledWith(false);
      expect(document.querySelector("[data-cloud-recommendation]")).toBeNull();

      vi.useFakeTimers();
      try {
        send("vault-sync-progress", { path: "/vault", processed: 10, total: 643 });
        send("element:added", { slug: "Elements/First clip", tags: [], is_text: false });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(INDEXING_NOTICE_DELAY_MS);
        });
        expect(screen.queryByText("Indexing “vault”")).toBeNull();
        expect(screen.queryByText("This element is a file")).toBeNull();
        expect(vi.mocked(commands.completeFirstElementMarker)).not.toHaveBeenCalled();

        // This tab starts leading: the notice shows here, and it cannot be
        // closed: closing would hide the work and stop nothing (О13).
        rerender(view(true));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(vi.mocked(useThumbnailUpgrade)).toHaveBeenLastCalledWith(true);
        expect(screen.getByText("Indexing “vault”")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Hide" })).toBeNull();
      } finally {
        vi.useRealTimers();
        vi.mocked(commands.firstElementMarkerPending).mockResolvedValue(false);
      }
    });

    it("tells the space's iCloud conflicts in the lead tab only, with the side menu collapsed (ВК10)", async () => {
      const commands = await import("@/lib/commands");
      vi.mocked(commands.listVaultConflictPaths).mockResolvedValue(["Elements/Note.md"]);
      sidebarResizeState.collapsed = true;
      const view = (lead: boolean) => (
        <MemoryRouter initialEntries={["/"]}>
          <AppWithVault vaultPath="/vault" onVaultSelected={vi.fn()} tabPage lead={lead} />
        </MemoryRouter>
      );
      try {
        const { rerender } = render(view(false));
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        expect(screen.queryByText("iCloud sync conflict")).toBeNull();

        rerender(view(true));
        expect(await screen.findByText("iCloud sync conflict")).toBeInTheDocument();
        expect(screen.getByText("“Note” has versions from more than one device.")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Review" })).toBeInTheDocument();
      } finally {
        vi.mocked(commands.listVaultConflictPaths).mockResolvedValue([]);
        sidebarResizeState.collapsed = false;
      }
    });

    it("opens a space from the switcher in a new tab of this window (В52)", async () => {
      renderTab();
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
      fireEvent.click(screen.getByRole("button", { name: "Open other space in a new tab" }));
      expect(commandMocks.newTab).toHaveBeenCalledWith("other-space-id");
    });

    it("offers no new tab on a page that is not a tab", async () => {
      renderTab({ tabPage: false });
      await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
      expect(screen.queryByRole("button", { name: "Open other space in a new tab" })).toBeNull();
    });

    describe("the sidebar shown for the keyboard hears the backend (SPEC_KEYBOARD.md, М8)", () => {
      beforeEach(() => {
        sidebarResizeState.collapsed = true;
        sidebarResizeState.toggleCollapsed.mockClear();
        commandMocks.reportSidebarOverlay.mockClear();
        commandMocks.setWindowSidebar.mockClear();
        feedKeyboardFocus.take.mockReset().mockReturnValue(true);
        feedKeyboardFocus.release.mockReset();
      });

      afterEach(() => {
        sidebarResizeState.collapsed = false;
      });

      const barEntry = (name: string) => within(document.querySelector("[data-bottom-action-bar]") as HTMLElement)
        .queryByRole("button", { name });
      const focusedRowKey = () => document.querySelector("[data-sidebar-mock]")
        ?.getAttribute("data-sidebar-mock-keyboard-row") ?? null;

      async function visit() {
        renderTab();
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        expect(commandMocks.reportSidebarOverlay).toHaveBeenLastCalledWith("beside");
        fireEvent.click(screen.getByRole("button", { name: "Reach the feed's left edge" }));
        expect(focusedRowKey()).toBe("all");
        expect(barEntry("⌃⌘S Hide Sidebar")).not.toBeNull();
        expect(commandMocks.reportSidebarOverlay).toHaveBeenLastCalledWith("open");
      }

      it.each([
        ["the toggle of ⌃⌘S, the View item and the tab bar's button", { kind: "toggle" }],
        ["the swipe left", { kind: "swipe", open: false }],
      ])("%s ends the visit, hides it and stores nothing", async (_name, intent) => {
        await visit();
        act(() => send("sidebar-overlay-command", intent));
        await waitFor(() => expect(focusedRowKey()).toBeNull());
        expect(barEntry("⌃⌘S Show Sidebar")).not.toBeNull();
        // As ArrowRight: the page takes the focus back.
        expect(feedKeyboardFocus.take).toHaveBeenCalledTimes(1);
        expect(commandMocks.reportSidebarOverlay).toHaveBeenLastCalledWith("beside");
        // The stored state stays hidden: no write, and no toggle of it either.
        expect(commandMocks.setWindowSidebar).not.toHaveBeenCalled();
        expect(sidebarResizeState.toggleCollapsed).not.toHaveBeenCalled();
      });

      it("the swipe right changes nothing", async () => {
        await visit();
        act(() => send("sidebar-overlay-command", { kind: "swipe", open: true }));
        expect(focusedRowKey()).toBe("all");
        expect(barEntry("⌃⌘S Hide Sidebar")).not.toBeNull();
        expect(feedKeyboardFocus.take).not.toHaveBeenCalled();
        expect(commandMocks.setWindowSidebar).not.toHaveBeenCalled();
        expect(sidebarResizeState.toggleCollapsed).not.toHaveBeenCalled();
      });

      it("a second toggle after the visit is the person's own, once", async () => {
        await visit();
        act(() => send("sidebar-overlay-command", { kind: "toggle" }));
        await waitFor(() => expect(focusedRowKey()).toBeNull());
        // The mirror lags the page by a report: the backend forwards this one too.
        act(() => send("sidebar-overlay-command", { kind: "toggle" }));
        expect(sidebarResizeState.toggleCollapsed).toHaveBeenCalledTimes(1);
      });

      it("the report says beside after → Back too", async () => {
        await visit();
        fireEvent.click(within(document.querySelector("[data-bottom-action-bar]") as HTMLElement).getByRole("button", { name: "→ Back" }));
        expect(focusedRowKey()).toBeNull();
        expect(commandMocks.reportSidebarOverlay).toHaveBeenLastCalledWith("beside");
      });
    });

    describe("in a narrow window (SPEC_NARROW_WINDOW.md, У4 по У7, У12)", () => {
      const wideWindow = window.innerWidth;
      const resizeWindow = (width: number) => act(() => {
        window.innerWidth = width;
        window.dispatchEvent(new Event("resize"));
      });
      const panel = () => screen.queryByRole("dialog", { name: "Sidebar" });
      const feed = () => document.querySelector("main[data-below-top-row]");

      beforeEach(() => {
        window.innerWidth = 500;
        commandMocks.reportSidebarOverlay.mockClear();
        sidebarResizeState.toggleCollapsed.mockClear();
      });

      afterEach(() => {
        window.innerWidth = wideWindow;
        sidebarResizeState.collapsed = false;
      });

      it("lays the sidebar over the feed only when opened, the space switcher with it (У4, У12)", async () => {
        renderTab();
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        // Closed: neither the sidebar nor its filter row in the page.
        expect(document.querySelector("[data-app-top-sidebar-segment]")).toBeNull();
        expect(document.querySelector("[data-sidebar-mock]")).toBeNull();
        expect(screen.queryByRole("textbox", { name: "Find or create collection" })).toBeNull();
        expect(commandMocks.reportSidebarOverlay).toHaveBeenLastCalledWith("closed");

        // The backend hands the toggle to the page (47.3b).
        act(() => send("sidebar-overlay-command", { kind: "toggle" }));
        const opened = panel();
        expect(opened).not.toBeNull();
        expect(opened?.querySelector("[data-sidebar-mock]")).not.toBeNull();
        expect(opened?.querySelector("[data-top-chrome-space-search-group]")).not.toBeNull();
        expect(feed()).toHaveAttribute("inert");
        expect(document.querySelector("header")).toHaveAttribute("inert");
        expect(commandMocks.reportSidebarOverlay).toHaveBeenLastCalledWith("open");
        // The toggle beside the feed is not touched over it.
        expect(sidebarResizeState.toggleCollapsed).not.toHaveBeenCalled();

        // A collection goes, then the sidebar closes (У6).
        fireEvent.click(within(opened as HTMLElement).getByRole("link", { name: "alpha" }));
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1"));
        expect(commandMocks.reportSidebarOverlay).toHaveBeenLastCalledWith("closed");
        expect(feed()).not.toHaveAttribute("inert");
        await waitFor(() => expect(panel()).toBeNull());
      });

      it("opens on the bottom bar's button and on a swipe, and closes on a swipe back (У4, У11)", async () => {
        renderTab();
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        const barToggle = () => document.querySelector("[data-bar-entry='toggle-sidebar'] button");
        expect(barToggle()).toHaveTextContent("Show Sidebar");
        fireEvent.click(barToggle() as HTMLElement);
        expect(panel()).not.toBeNull();
        expect(barToggle()).toHaveTextContent("Hide Sidebar");

        act(() => send("sidebar-overlay-command", { kind: "swipe", open: false }));
        expect(commandMocks.reportSidebarOverlay).toHaveBeenLastCalledWith("closed");
        act(() => send("sidebar-overlay-command", { kind: "swipe", open: true }));
        expect(commandMocks.reportSidebarOverlay).toHaveBeenLastCalledWith("open");
      });

      it("opens on ⇧⌘F with the cursor in the collections' filter, and Enter there closes it (У11)", async () => {
        renderTab();
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        act(() => send("surface-search-shortcut", "sidebar"));
        const filter = screen.getByRole("textbox", { name: "Find or create collection" });
        expect(panel()).toContainElement(filter);
        expect(filter).toHaveFocus();

        fireEvent.change(filter, { target: { value: "alpha" } });
        fireEvent.keyDown(filter, { key: "Enter" });
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1"));
        expect(commandMocks.reportSidebarOverlay).toHaveBeenLastCalledWith("closed");
      });

      it("stands beside the feed, shown, when the window widens with it open (У7)", async () => {
        sidebarResizeState.collapsed = true;
        renderTab();
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        act(() => send("sidebar-overlay-command", { kind: "toggle" }));
        expect(panel()).not.toBeNull();

        resizeWindow(1200);
        expect(sidebarResizeState.toggleCollapsed).toHaveBeenCalledTimes(1);
        expect(commandMocks.reportSidebarOverlay).toHaveBeenLastCalledWith("beside");
        expect(document.querySelector("[data-app-top-sidebar-segment]")).not.toBeNull();
      });

      it("puts every command of the bottom bar at the left in one scrolling row, and back on widening (У13)", async () => {
        renderTab();
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        const row = () => document.querySelector("[data-bottom-action-bar] [data-bottom-bar-row]");
        const spacer = () => document.querySelector("[data-bottom-action-bar] [data-bar-spacer]");
        expect(row()).not.toBeNull();
        expect(spacer()).toBeNull();
        expect(row()?.querySelector("[data-bar-entry='toggle-sidebar']")).not.toBeNull();
        expect(row()?.querySelector("[data-bar-entry='settings']")).not.toBeNull();

        resizeWindow(1200);
        expect(row()).toBeNull();
        expect(spacer()).not.toBeNull();
      });

      it("gives an open element's name the whole top row, in a narrow window and beside the open sidebar, and the place back with no element (У15)", async () => {
        renderTab();
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        // The place's switcher stays in the page; away, it is inert, faded out
        // and out of the row's flow (23.10.2026).
        const place = () => {
          const slot = document.querySelector("[data-top-collection-switcher-slot]");
          return slot && !slot.hasAttribute("inert") ? slot : null;
        };
        const contentSegment = () =>
          document.querySelector("[data-main-secondary-top-bar-content-segment]") as HTMLElement;
        const detailLayer = () => document.querySelector("[data-secondary-detail-top-menu]") as HTMLElement | null;
        // No element: the place stands in the row.
        expect(place()).not.toBeNull();
        expect(contentSegment().previousElementSibling).toBe(place());

        fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
        await waitFor(() => expect(detailLayer()).toHaveAttribute("data-entered", "true"));
        // The element's name with its menu and close button take the row:
        // nothing stands before them, so no path's line either.
        expect(place()).toBeNull();
        // Before the half only the place's faded-out slot, out of the flow.
        expect(contentSegment().previousElementSibling).toHaveAttribute("inert");
        expect(contentSegment()).toHaveClass("flex-1");
        expect(contentSegment()).not.toHaveAttribute("data-path-element-line");
        expect(contentSegment()).not.toHaveClass("border-l");
        const name = document.querySelector("[data-secondary-detail-element-name]");
        expect(name).toHaveTextContent("alpha-element");
        // A name that does not fit ends in an ellipsis, as before.
        expect(name).toHaveClass("truncate");
        expect(within(detailLayer() as HTMLElement).getByRole("button", { name: "Close" })).toBeInTheDocument();

        // The sidebar open over the feed: the row under its panel is the one
        // of the closed sidebar, the element's name alone (У12; 11.11.2026).
        act(() => send("sidebar-overlay-command", { kind: "toggle" }));
        expect(panel()).not.toBeNull();
        expect(place()).toBeNull();
        expect(detailLayer()).toHaveAttribute("data-entered", "true");
        expect(document.querySelector("header [data-vault-switcher]")).toBeNull();
        act(() => send("sidebar-overlay-command", { kind: "toggle" }));
        await waitFor(() => expect(panel()).toBeNull());

        // A wide window with the sidebar open beside the feed: the sidebar
        // shows the place, the name keeps the row (23.10.2026).
        resizeWindow(1200);
        expect(place()).toBeNull();
        expect(contentSegment()).not.toHaveAttribute("data-path-element-line");

        // Narrow again, the element closes: the place comes back once the name
        // has left the row.
        resizeWindow(500);
        expect(place()).toBeNull();
        fireEvent.click(within(detailLayer() as HTMLElement).getByRole("button", { name: "Close" }));
        await waitFor(() => expect(detailLayer()).toBeNull());
        expect(place()).not.toBeNull();
        expect(contentSegment().previousElementSibling).toBe(place());
        expect(contentSegment()).not.toHaveAttribute("data-path-element-line");
      });

      it("names the place alone in the row, first, under the sidebar over the feed as with it closed (У12; 11.11.2026)", async () => {
        renderTab({}, "/channel/alpha");
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("alpha:1"));
        const header = () => document.querySelector("header.chrome-row") as HTMLElement;
        const rowStart = () => header().firstElementChild?.firstElementChild;
        // Closed: no segment at all, the place's name first in the row.
        expect(document.querySelector("[data-app-top-sidebar-segment]")).toBeNull();
        expect(rowStart()).toBe(topPlace("alpha").closest("[data-top-collection-switcher-slot]"));
        expect(header().querySelector("[data-vault-switcher]")).toBeNull();
        expect(header().querySelectorAll('[data-top-row-line="sidebar-edge"]')).toHaveLength(0);

        // Open over the feed: the switcher in the panel, the row under it the same.
        act(() => send("sidebar-overlay-command", { kind: "toggle" }));
        expect(within(panel() as HTMLElement).getByRole("button", { name: "vault" })).toBeInTheDocument();
        expect(document.querySelector("[data-app-top-sidebar-segment]")).toBeNull();
        expect(rowStart()).toBe(topPlace("alpha").closest("[data-top-collection-switcher-slot]"));
        expect(header().querySelector("[data-vault-switcher]")).toBeNull();
        expect(header()).toHaveAttribute("inert");
      });

      // Everything under the panel is inert: the open element's name cannot take
      // the focus (SPEC_FRONTEND.md, «RenameElementDialog»).
      it("opens the dialog from a menu of the open element while the sidebar lies over the feed", async () => {
        renderTab();
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
        await waitFor(() => expect(document.querySelector("[data-secondary-detail-element-name]")).not.toBeNull());
        act(() => send("sidebar-overlay-command", { kind: "toggle" }));
        fireEvent.click(within(panel() as HTMLElement).getByRole("button", { name: "Preview menu of alpha-element" }));
        fireEvent.click(await screen.findByRole("menuitem", { name: "Rename…" }));
        await waitFor(() => expect(screen.getByRole("textbox", { name: "Filename" })).toHaveValue("alpha-element"));
        expect(screen.queryByRole("textbox", { name: "Rename file" })).toBeNull();
      });

      it("comes over the feed at once on the View menu's toggle, and by the level on the tab bar's (SPEC_MOTION_LEVELS.md, С2, УД4)", async () => {
        // The page's shell takes the backend's word (`sidebar-key-command`).
        let keyCommand = false;
        const takeSidebarKeyCommand = () => {
          const taken = keyCommand;
          keyCommand = false;
          return taken;
        };
        renderTab({ takeSidebarKeyCommand });
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        keyCommand = true;
        act(() => send("sidebar-overlay-command", { kind: "toggle" }));
        expect(document.querySelector("[data-sidebar-overlay]")).toHaveAttribute("data-motion-key", "");
        act(() => send("sidebar-overlay-command", { kind: "toggle" }));
        // The tab bar's button, the word taken by the toggle before.
        act(() => send("sidebar-overlay-command", { kind: "toggle" }));
        expect(document.querySelector("[data-sidebar-overlay]")).not.toHaveAttribute("data-motion-key");
      });

      it("leaves a collapsed sidebar collapsed when the window widens with it closed (У7)", async () => {
        sidebarResizeState.collapsed = true;
        renderTab();
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        resizeWindow(1200);
        expect(sidebarResizeState.toggleCollapsed).not.toHaveBeenCalled();
      });
    });

    describe("the page shell", () => {
      beforeEach(() => {
        vi.mocked(isTauri).mockReturnValue(true);
        commandMocks.getVaultPath.mockResolvedValue("/vault");
      });

      it("boots from the tab's bootstrap: the window's sidebar, then its changes (В56)", async () => {
        commandMocks.getTabBootstrap.mockResolvedValue(bootstrap({ sidebar: { width_px: 420, collapsed: true } }));
        render(<App />);
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        expect(sidebarResizeState.windowSidebar).toEqual({ width_px: 420, collapsed: true });

        send("window-sidebar-changed", { width_px: 500, collapsed: false });
        await waitFor(() => {
          expect(sidebarResizeState.windowSidebar).toEqual({ width_px: 500, collapsed: false });
        });
        expect(commandMocks.setWindowSidebar).not.toHaveBeenCalled();
      });

      it("tells the sidebar a layout the View menu made, which stands at once (SPEC_MOTION_LEVELS.md, С1, УД4, п. 1)", async () => {
        commandMocks.getTabBootstrap.mockResolvedValue(bootstrap({ sidebar: { width_px: 420, collapsed: false } }));
        render(<App />);
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        expect(sidebarResizeState.windowChangeByKey()).toBe(false);

        send("sidebar-key-command");
        send("window-sidebar-changed", { width_px: 420, collapsed: true });
        await waitFor(() => expect(sidebarResizeState.windowSidebar).toEqual({ width_px: 420, collapsed: true }));
        expect(sidebarResizeState.windowChangeByKey()).toBe(true);

        // The tab bar's button: no word before it.
        send("window-sidebar-changed", { width_px: 420, collapsed: false });
        await waitFor(() => expect(sidebarResizeState.windowSidebar).toEqual({ width_px: 420, collapsed: false }));
        expect(sidebarResizeState.windowChangeByKey()).toBe(false);
      });

      it("reports its first frame, pauses its media when hidden and reports a frame when shown again (В5, В41)", async () => {
        commandMocks.getTabBootstrap.mockResolvedValue(bootstrap());
        render(<App />);
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        await waitFor(() => expect(commandMocks.tabPainted).toHaveBeenCalledTimes(1));

        const video = document.createElement("video");
        document.body.appendChild(video);
        const pause = vi.spyOn(video, "pause");
        try {
          send("tab-visibility-changed", { visible: false });
          expect(pause).toHaveBeenCalled();
          expect(isTabVisible()).toBe(false);

          send("tab-visibility-changed", { visible: true });
          expect(isTabVisible()).toBe(true);
          await waitFor(() => expect(commandMocks.tabPainted).toHaveBeenCalledTimes(2));
        } finally {
          video.remove();
        }
      });

      it("shows the space picker when its space is forgotten (В70)", async () => {
        commandMocks.getTabBootstrap.mockResolvedValue(bootstrap());
        render(<App />);
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));

        send("tab-space-forgotten");

        expect(await screen.findByText("Vault Picker")).toBeInTheDocument();
      });

      it("takes the stored mode and sidebar into the first tab and window, once (В79)", async () => {
        localStorage.setItem("mine.mainViewMode", "graph");
        localStorage.setItem("mine:sidebar", JSON.stringify({ width: 420, collapsed: true }));
        localStorage.setItem("mine:recentTags", JSON.stringify(["alpha"]));
        // No saved windows were read at this launch.
        commandMocks.getTabBootstrap.mockResolvedValue(bootstrap({ fresh_start: true }));
        render(<App />);

        expect(await screen.findByTestId("graph-view")).toBeInTheDocument();
        expect(commandMocks.setWindowSidebar).toHaveBeenCalledWith({ width_px: 420, collapsed: true });
        expect(sidebarResizeState.windowSidebar).toEqual({ width_px: 420, collapsed: true });
        expect(localStorage.getItem("mine.mainViewMode")).toBeNull();
        expect(localStorage.getItem("mine:sidebar")).toBeNull();
        expect(localStorage.getItem("mine:recentTags")).toBeNull();
        await waitFor(() => {
          expect(commandMocks.reportTabView).toHaveBeenCalledWith(tabView({ mode: "graph" }));
        }, { timeout: 2000 });
      });

      it("keeps the stored mode for the first space a tab opens from the picker (В79)", async () => {
        localStorage.setItem("mine.mainViewMode", "graph");
        commandMocks.getVaultPath.mockResolvedValue(null);
        commandMocks.getTabBootstrap.mockResolvedValue(bootstrap({ space: { kind: "picker" }, fresh_start: true }));
        render(<App />);

        expect(await screen.findByText("Vault Picker")).toBeInTheDocument();
        expect(localStorage.getItem("mine.mainViewMode")).toBeNull();

        send("vault-selected", { path: "/vault" });

        expect(await screen.findByTestId("graph-view")).toBeInTheDocument();
      });

      it("keeps saved windows over the stored values and still deletes them (В79)", async () => {
        localStorage.setItem("mine.mainViewMode", "graph");
        localStorage.setItem("mine:sidebar", JSON.stringify({ width: 420, collapsed: true }));
        commandMocks.getTabBootstrap.mockResolvedValue(bootstrap({ fresh_start: false }));
        render(<App />);

        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        expect(screen.queryByTestId("graph-view")).toBeNull();
        expect(commandMocks.setWindowSidebar).not.toHaveBeenCalled();
        expect(sidebarResizeState.windowSidebar).toEqual({ width_px: 360, collapsed: false });
        expect(localStorage.getItem("mine.mainViewMode")).toBeNull();
        expect(localStorage.getItem("mine:sidebar")).toBeNull();
      });

      it("shows the next and the previous tab on ⌃Tab and ⌃⇧Tab, and leaves the menu's chords to the menu (В55, В57)", async () => {
        commandMocks.getTabBootstrap.mockResolvedValue(bootstrap());
        render(<App />);
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));

        const input = screen.getByRole("textbox", { name: "Find or create collection" });
        fireEvent.keyDown(input, { key: "Tab", code: "Tab", ctrlKey: true });
        expect(commandMocks.activateAdjacentTab).toHaveBeenLastCalledWith(true);
        fireEvent.keyDown(window, { key: "Tab", code: "Tab", ctrlKey: true, shiftKey: true });
        expect(commandMocks.activateAdjacentTab).toHaveBeenLastCalledWith(false);
        expect(commandMocks.activateAdjacentTab).toHaveBeenCalledTimes(2);

        // ⇧⌘] is the native menu's; a bare Tab is the view's.
        fireEvent.keyDown(window, { key: "]", code: "BracketRight", metaKey: true, shiftKey: true });
        fireEvent.keyDown(window, { key: "Tab", code: "Tab" });
        expect(commandMocks.activateAdjacentTab).toHaveBeenCalledTimes(2);
        expect(await screen.findByTestId("graph-view")).toBeInTheDocument();
      });

      it("draws no top line of its own under the tab bar, and keeps it on a page that is not a tab (В43)", async () => {
        commandMocks.getTabBootstrap.mockResolvedValue(bootstrap());
        const { unmount } = render(<App />);
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        expect(document.querySelector("[data-chrome-frame-edge=top]")).toBeNull();
        expect(document.querySelector("[data-chrome-frame-edge=bottom]")).not.toBeNull();
        expect(document.querySelector("[data-chrome-shell]")?.firstElementChild?.tagName).toBe("HEADER");
        unmount();

        commandMocks.getTabBootstrap.mockResolvedValue(null);
        render(<App />);
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        expect(document.querySelector("[data-chrome-frame-edge=top]")).not.toBeNull();
      });
    });

    // The page's commands over the image preview (SPEC_MEDIA_ASSET_ACTIONS.md,
    // «Команды при открытом просмотре»; user's decision of 15.11.2026).
    describe("commands over the image preview", () => {
      beforeEach(() => {
        vi.mocked(isTauri).mockReturnValue(true);
        commandMocks.getVaultPath.mockResolvedValue("/vault");
        commandMocks.getTabBootstrap.mockResolvedValue(bootstrap({ sidebar: { width_px: 360, collapsed: false } }));
        folderDialog.mockReset();
        folderDialog.mockResolvedValue(null);
        selectVaultMock.mockClear();
        commandMocks.openSettingsWindow.mockClear();
      });

      afterEach(() => {
        delete (HTMLElement.prototype as { animate?: unknown }).animate;
        sidebarResizeState.collapsed = false;
      });

      const viewer = () => document.querySelector<HTMLElement>("[data-image-preview-overlay]");
      const search = () => document.querySelector("[data-search-overlay]");

      /** The tab with an element open and its picture in the viewer. */
      async function openPicture() {
        render(<App />);
        await waitFor(() => expect(screen.getByTestId("grid")).toHaveTextContent("__all__:2"));
        fireEvent.click(screen.getByRole("button", { name: "Open alpha-element" }));
        await waitFor(() => expect(screen.getByTestId("detail-title")).toBeInTheDocument());
        fireEvent.click(screen.getByRole("button", { name: "Open picture" }));
        expect(viewer()).not.toBeNull();
        return viewer()!;
      }

      /** The fades a press asks for, held until the test ends them. */
      function holdFades() {
        const fades: { node: Element; onfinish: (() => void) | null }[] = [];
        Object.defineProperty(HTMLElement.prototype, "animate", {
          configurable: true,
          value(this: HTMLElement) {
            const fade = { node: this as Element, onfinish: null as (() => void) | null, cancel: vi.fn(), commitStyles: vi.fn() };
            fades.push(fade);
            return fade;
          },
        });
        return {
          started: () => fades.length > 0,
          finish: () => act(() => fades[0]?.onfinish?.()),
        };
      }

      it("⌘F of the menu takes the picture away in its frame and opens the search at once", async () => {
        await openPicture();
        act(() => send("surface-search-shortcut", "main"));
        expect(viewer()).toBeNull();
        expect(search()).not.toBeNull();
        expect(document.querySelector("[data-search-overlay-scrim]")).not.toHaveAttribute("data-scrim-handed-over");
      });

      it("the tab bar's search fades the picture first, then the search opens on the scrim it hands over", async () => {
        await openPicture();
        const fades = holdFades();
        act(() => send("surface-search-shortcut", "main-button"));
        expect(fades.started()).toBe(true);
        expect(viewer()).not.toBeNull();
        expect(search()).toBeNull();
        fades.finish();
        expect(viewer()).toBeNull();
        expect(search()).not.toBeNull();
        expect(document.querySelector("[data-search-overlay-scrim]")).toHaveAttribute("data-scrim-handed-over", "");
        // One scrim: the picture's went in the frame the search's came.
        expect(document.querySelectorAll(".modal-scrim")).toHaveLength(1);
        // Closed and opened again, the search's scrim comes in on its own.
        act(() => send("surface-search-shortcut", "main"));
        await waitFor(() => expect(search()).toBeNull());
        act(() => send("surface-search-shortcut", "main"));
        expect(document.querySelector("[data-search-overlay-scrim]")).not.toHaveAttribute("data-scrim-handed-over");
      });

      it("⇧⌘F takes the picture away and goes to the collections' search", async () => {
        await openPicture();
        act(() => send("surface-search-shortcut", "sidebar"));
        expect(viewer()).toBeNull();
        expect(search()).toBeNull();
      });

      it("the View menu's ⌃⌘S takes the picture away and the sidebar stands at once", async () => {
        await openPicture();
        act(() => {
          send("sidebar-key-command");
          send("window-sidebar-changed", { width_px: 360, collapsed: true });
        });
        expect(viewer()).toBeNull();
        expect(sidebarResizeState.windowSidebar).toEqual({ width_px: 360, collapsed: true });
        expect(sidebarResizeState.windowChangeByKey()).toBe(true);
      });

      it("the tab bar's sidebar button: the sidebar waits for the picture to fade out", async () => {
        await openPicture();
        const fades = holdFades();
        act(() => send("window-sidebar-changed", { width_px: 360, collapsed: true }));
        expect(fades.started()).toBe(true);
        expect(viewer()).not.toBeNull();
        expect(sidebarResizeState.windowSidebar).toEqual({ width_px: 360, collapsed: false });
        fades.finish();
        expect(viewer()).toBeNull();
        expect(sidebarResizeState.windowSidebar).toEqual({ width_px: 360, collapsed: true });
      });

      it("⇧⌘N takes the picture away and makes a collection", async () => {
        commandMocks.createUntitledChannel.mockResolvedValue({ tag: "Untitled Collection" } as ChannelDto);
        sidebarResizeState.collapsed = true;
        const overlay = await openPicture();
        fireEvent.keyDown(overlay, { key: "N", code: "KeyN", metaKey: true, shiftKey: true });
        expect(viewer()).toBeNull();
        await waitFor(() => expect(commandMocks.createUntitledChannel).toHaveBeenCalledTimes(1));
      });

      it("⇧⌘O asks for a folder over the picture, which goes only with the space", async () => {
        const overlay = await openPicture();
        folderDialog.mockResolvedValueOnce("/vault");
        fireEvent.keyDown(overlay, { key: "O", code: "KeyO", metaKey: true, shiftKey: true });
        await waitFor(() => expect(folderDialog).toHaveBeenCalledTimes(1));
        await act(async () => {
          await Promise.resolve();
        });
        expect(selectVaultMock).not.toHaveBeenCalled();
        expect(viewer()).not.toBeNull();

        folderDialog.mockResolvedValueOnce("/other");
        fireEvent.keyDown(viewer()!, { key: "O", code: "KeyO", metaKey: true, shiftKey: true });
        await waitFor(() => expect(selectVaultMock).toHaveBeenCalledWith("/other"));
      });

      it("⌘/ opens Settings in its own window and the picture stays", async () => {
        const overlay = await openPicture();
        fireEvent.keyDown(overlay, { key: "/", code: "Slash", metaKey: true });
        expect(commandMocks.openSettingsWindow).toHaveBeenCalledWith("shortcuts");
        expect(viewer()).not.toBeNull();
      });

      it("keeps the viewer's keys: ⌘[, ⌘K, ⇥ and ⌘⌥↓ neither close the picture nor act under it", async () => {
        const overlay = await openPicture();
        for (const key of [
          { key: "[", code: "BracketLeft", metaKey: true },
          { key: "k", code: "KeyK", metaKey: true },
          { key: "Tab", code: "Tab" },
          { key: "ArrowDown", code: "ArrowDown", metaKey: true, altKey: true },
        ]) {
          fireEvent.keyDown(overlay, key);
          expect(viewer()).not.toBeNull();
        }
        expect(screen.getByTestId("detail-title")).toHaveTextContent("alpha-element");
      });
    });
  });
});
