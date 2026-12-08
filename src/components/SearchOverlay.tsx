// Search Overlay — поиск по элементам (SPEC_SEARCH_OVERLAY.md).
//
// Modal navigation search: input header, one-line result rows (file name,
// then the first-match text) on the left, a real read-only element preview of the active result on
// the right while the list beside it keeps at least the preview's width.
// Reuses the existing hybrid-search backend contract
// (`search_grid_elements` + `search_match`) and the standalone element
// renderer; owns no IPC beyond the debounced search request.

import { openPlaceOf, type OpenPlace } from "@/lib/openPlace";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefCallback,
} from "react";
import { flushSync } from "react-dom";
import { X } from "lucide-react";
import { openLinkInBrowser } from "@/lib/systemActions";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ReadOnlyElementPreview } from "@/components/FeedElement";
import { DropdownMenuPortalContainerProvider } from "@/components/ui/dropdown-menu";
import { microPreviewFromLightElement } from "@/components/MicroPreviewThumbnail";
import {
  MetadataRow,
  MetadataLinkValue,
  METADATA_VALUE_BASE_CLASSES,
} from "@/components/MetadataRow";
import { domainFromUrl, isSafeUrl, fallbackThumbsRoot } from "@/lib/assets";
import { isSearchSuperseded, listGridElements, searchGridElements } from "@/lib/commands";
import { normalizeSurfaceSearchQuery } from "@/lib/searchQuery";
import { groupByRecency } from "@/lib/recencyBuckets";
import { deriveSearchResultRow } from "@/lib/searchResultRow";
import { SEARCH_INPUT_SUPPRESSION_PROPS } from "@/lib/searchInputSuppression";
import { commandById, commandPressed } from "@/lib/commandRegistry";
import { ElementRow } from "@/components/ElementRow";
import type { MembershipAnswer } from "@/components/CollectionPicker";
import { ElementRowActions, elementRowActionsReservePx } from "@/components/ElementRowActions";
import { cn } from "@/lib/utils";
import type { LightElement, TagCount } from "@/types";

/** One request, top results only — refining the query beats paging (SPEC). */
export const SEARCH_OVERLAY_RESULT_LIMIT = 200;

/**
 * Empty-query state shows the freshest saved elements (Р-13/Р-14,
 * SPEC_SEARCH_OVERLAY.md): a springboard to recent work, not a history
 * browser — one or two screens, beyond that the user searches.
 */
export const SEARCH_OVERLAY_RECENT_LIMIT = 20;

/** Same live-typing debounce as the rest of surface search (SPEC_SEARCH.md). */
const SEARCH_OVERLAY_DEBOUNCE_MS = 100;

/** From two characters the query searches everything: text, names,
 *  authors, addresses and meaning. */
export const SEARCH_OVERLAY_MIN_QUERY_CHARS = 2;

/** One letter or digit is searched too, by file names only (user's decision
 *  of 15.11.2026, SPEC_SEARCH_OVERLAY.md, «Минимальная длина запроса»): the
 *  backend narrows it. The class is Rust's `char::is_alphanumeric`, the one
 *  the backend tests, so neither side searches what the other waits on. */
const SEARCH_OVERLAY_INITIAL = /^[\p{Alphabetic}\p{Nd}\p{Nl}\p{No}]$/u;

/** Whether the typed text is searched: from two characters, or one letter
 *  or digit. Anything shorter is still being typed. */
export function searchOverlayQueryReady(normalizedQuery: string): boolean {
  const characters = Array.from(normalizedQuery);
  return characters.length >= SEARCH_OVERLAY_MIN_QUERY_CHARS
    || (characters.length === 1 && SEARCH_OVERLAY_INITIAL.test(normalizedQuery));
}

/**
 * The preview column's width, its left border and padding included
 * (border-box). The one owner of the number: the column takes its width from
 * it, and the overlay drops the column when the results list beside it would
 * be narrower than the column itself (SPEC_SEARCH_OVERLAY.md, «Поверхность»).
 */
export const SEARCH_OVERLAY_PREVIEW_WIDTH_PX = 320;

/** Whether the overlay's body, `bodyWidth` wide, holds the preview column:
 *  the results list beside it keeps at least the column's own width. */
function searchOverlayPreviewFits(bodyWidth: number): boolean {
  return bodyWidth - SEARCH_OVERLAY_PREVIEW_WIDTH_PX >= SEARCH_OVERLAY_PREVIEW_WIDTH_PX;
}

function searchOverlayOptionDomId(elementId: number): string {
  return `search-overlay-option-${elementId}`;
}

interface SearchOverlayProps {
  open: boolean;
  query: string;
  vaultPath: string;
  thumbsRootPath?: string;
  onQueryChange: (query: string) => void;
  onClose: () => void;
  /** Open a row's element: here, or with ⌘ in a new tab and with ⇧⌘ in a new
   *  window (SPEC_TABS.md, В82). */
  onOpenElement: (element: LightElement, place?: OpenPlace) => void;
  /** Lazy collections for the metadata panel (existing batched tags command). */
  loadElementTags?: (slugs: string[]) => Promise<Map<string, string[]>>;
  /** A result row's commands (Connect, Source, More) are the feed element's. */
  tags?: TagCount[];
  currentTag?: string;
  onToggleTag?: (slug: string, tag: string, hasTag: boolean) => MembershipAnswer;
  onCreateAndAssign?: (tag: string, elementSlug: string) => void | Promise<unknown>;
  onRequestRename?: (element: LightElement) => void;
  onRequestDelete?: (slug: string) => void;
  /** Opened from over the image preview by a press: the preview's scrim is
   *  this one's, standing, and it does not come in again (user's decision
   *  of 15.11.2026). Held for the whole opening. */
  scrimHandedOver?: boolean;
}

export function SearchOverlay({
  open,
  query,
  vaultPath,
  thumbsRootPath,
  onQueryChange,
  onClose,
  onOpenElement,
  loadElementTags,
  tags = [],
  currentTag,
  onToggleTag,
  onCreateAndAssign,
  onRequestRename,
  onRequestDelete,
  scrimHandedOver = false,
}: SearchOverlayProps) {
  const [results, setResults] = useState<LightElement[] | null>(null);
  const [resultHasMore, setResultHasMore] = useState(false);
  const [settledQueryKey, setSettledQueryKey] = useState<string | null>(null);
  // The text whose request failed, with the reason. The error belongs to that
  // text only: typing on hides it, and a later answer replaces it (Г4.3).
  const [failedQuery, setFailedQuery] = useState<{ key: string; message: string } | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  // Collections for the metadata panel: lazy per active row, cached per slug,
  // invalidated together with the result set on vault mutations.
  const [tagsBySlug, setTagsBySlug] = useState<Map<string, string[]>>(new Map());

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Answers that replaced the rows: the list starts again at its top. A
  // silent refresh keeps the place the person scrolled to.
  const [rowsReplacedSequence, setRowsReplacedSequence] = useState(0);
  // Arrow presses: the list scrolls to the active row only when the keyboard
  // moved it. The pointer, a silent refresh and a deletion never scroll it.
  const [keyboardMoveSequence, setKeyboardMoveSequence] = useState(0);
  const requestSequenceRef = useRef(0);
  /// The query Enter was pressed for before its results arrived: the first
  /// result of exactly that query opens once it settles (А6.11).
  const pendingOpenRef = useRef<string | null>(null);
  // Pointer ownership starts only after a real pointermove with new
  // coordinates, so keyboard scrolling under a resting cursor does not steal
  // the active row (CollectionPicker contract).
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  // The row the pointer is on: its commands show while it is also the active
  // row. Arrows, the wheel and leaving the list let go of it.
  const [pointerSlug, setPointerSlug] = useState<string | null>(null);
  // The row whose menu is open holds the active row and its commands.
  const [menuSlug, setMenuSlug] = useState<string | null>(null);
  // ⌘K presses, answered by the active row's More menu.
  const [moreMenuRequestSequence, setMoreMenuRequestSequence] = useState(0);
  // The preview column stands while the list beside it keeps at least the
  // column's width. The overlay's own body decides, not the window; until
  // the body is first measured the column stands.
  const [previewShown, setPreviewShown] = useState(true);
  const bodyRef = useCallback<RefCallback<HTMLDivElement>>((body) => {
    if (!body) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      // The body has no border or padding: its content box is its width. The
      // layout width ignores the panel's opening zoom, which a client rect
      // would scale.
      const fits = searchOverlayPreviewFits(entry.contentRect.width);
      // The observer reports after layout and before paint: committing now
      // paints the frame with the right columns, never one with a cramped list.
      flushSync(() => setPreviewShown(fits));
    });
    observer.observe(body);
    return () => observer.disconnect();
  }, []);

  const normalizedQuery = normalizeSurfaceSearchQuery(query);
  const isRecentMode = normalizedQuery.length === 0;
  const queryReadyForSearch = isRecentMode || searchOverlayQueryReady(normalizedQuery);
  const currentQuerySettled = settledQueryKey === normalizedQuery;

  // searchQuery === null → recent mode: the same grid contract without a
  // query returns the canonical saved_at-DESC order (the feed's first page).
  const runSearch = useCallback(
    (searchQuery: string | null, options: { preserveActive: boolean }) => {
      const queryKey = searchQuery ?? "";
      const ask = () => {
        const sequence = ++requestSequenceRef.current;
        const request = searchQuery === null
          ? listGridElements({ kind: "everything" }, null, SEARCH_OVERLAY_RECENT_LIMIT, undefined, "search")
          : searchGridElements(undefined, searchQuery, SEARCH_OVERLAY_RESULT_LIMIT);
        void request
          .then((snapshot) => {
            if (requestSequenceRef.current !== sequence) return;
            if (!options.preserveActive) setRowsReplacedSequence((current) => current + 1);
            setResults((previous) => {
              if (options.preserveActive) {
                // Silent refresh (vault mutated): keep the user's place — follow
                // the active slug into the new result set, or clamp the index
                // when that element is gone (e.g. it was just deleted).
                setActiveIndex((index) => {
                  const activeSlugBefore = previous?.[index]?.slug ?? null;
                  const followed = activeSlugBefore
                    ? snapshot.elements.findIndex((candidate) => candidate.slug === activeSlugBefore)
                    : -1;
                  if (followed >= 0) return followed;
                  return Math.min(index, Math.max(0, snapshot.elements.length - 1));
                });
              } else {
                setActiveIndex(0);
              }
              return snapshot.elements;
            });
            setResultHasMore(snapshot.has_more);
            setSettledQueryKey(queryKey);
            setFailedQuery(null);
            // New rows under a resting pointer wait for it to move (С7.5).
            if (!options.preserveActive) setPointerSlug(null);
          })
          .catch((error: unknown) => {
            if (requestSequenceRef.current !== sequence) return;
            if (isSearchSuperseded(error)) {
              // The backend numbers a tab's searches as they reach it, and an
              // older request of this page reached it after this one. The stop
              // is the backend's saving, not a failure of this text: the rows
              // on screen stay, and this text is asked again.
              ask();
              return;
            }
            console.error("Search overlay query failed:", error);
            // The rows on screen answer an older text or an older vault: none
            // of them is this text's answer, so none stays to be clicked or
            // opened with Enter. An Enter waiting for this answer is dropped
            // with it rather than firing on a later silent refresh (Г4.3).
            pendingOpenRef.current = null;
            setResults(null);
            setResultHasMore(false);
            setSettledQueryKey(null);
            setActiveIndex(0);
            setFailedQuery({
              key: queryKey,
              message: error instanceof Error ? error.message : String(error),
            });
          });
      };
      ask();
    },
    [],
  );

  useEffect(() => {
    // New text: a response still in flight answers the old text and must not
    // land while this one waits out the debounce (А6.11). An Enter pressed for
    // the old text is dropped with it. Closing drops both the same way: the
    // overlay stays mounted, and a late answer must not open an element after
    // Escape (Б5.2).
    requestSequenceRef.current += 1;
    pendingOpenRef.current = null;
    if (!open) return;
    if (isRecentMode) {
      // Recent mode loads immediately: the debounce exists for the typing
      // race, a static list has nothing to wait for (Р-16).
      setActiveIndex(0);
      runSearch(null, { preserveActive: false });
      return;
    }
    if (!queryReadyForSearch) {
      setResults(null);
      setResultHasMore(false);
      setSettledQueryKey(null);
      setFailedQuery(null);
      setActiveIndex(0);
      return;
    }
    const timer = window.setTimeout(() => {
      runSearch(normalizedQuery, { preserveActive: false });
    }, SEARCH_OVERLAY_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [isRecentMode, normalizedQuery, open, queryReadyForSearch, runSearch]);

  // The result set is overlay-owned state, so vault mutations (delete, rename,
  // clipper saves, watcher events) must re-run the active query — including
  // recent mode, which is just the empty query. App dispatches
  // "vault-refreshed" after every fresh grid snapshot — the same invalidation
  // signal, replayed here without debounce.
  useEffect(() => {
    if (!open) return;
    const handler = () => {
      // Cached collections may be stale after the mutation too.
      setTagsBySlug(new Map());
      if (!queryReadyForSearch) return;
      runSearch(normalizedQuery || null, { preserveActive: true });
    };
    window.addEventListener("vault-refreshed", handler);
    return () => window.removeEventListener("vault-refreshed", handler);
  }, [normalizedQuery, open, queryReadyForSearch, runSearch]);

  // Optimistic delete: App announces a confirmed delete before the IPC and
  // snapshot reload finish, so the row vanishes the moment the user confirms.
  // The subsequent "vault-refreshed" re-runs the query and settles the truth.
  useEffect(() => {
    if (!open) return;
    const handler = (event: Event) => {
      const slug = (event as CustomEvent<{ slug?: string }>).detail?.slug;
      if (!slug) return;
      setResults((previous) => {
        if (!previous?.some((candidate) => candidate.slug === slug)) return previous;
        const next = previous.filter((candidate) => candidate.slug !== slug);
        setActiveIndex((index) => {
          const activeSlugBefore = previous[index]?.slug ?? null;
          const followed = activeSlugBefore
            ? next.findIndex((candidate) => candidate.slug === activeSlugBefore)
            : -1;
          if (followed >= 0) return followed;
          return Math.min(index, Math.max(0, next.length - 1));
        });
        return next;
      });
    };
    window.addEventListener("element-deleted", handler);
    return () => window.removeEventListener("element-deleted", handler);
  }, [open]);

  const resolvedThumbsRoot = useMemo(
    () => thumbsRootPath ?? fallbackThumbsRoot(vaultPath),
    [thumbsRootPath, vaultPath],
  );

  const rows = useMemo(
    () => (results ?? []).map((element) => ({
      element,
      row: deriveSearchResultRow(element),
      preview: microPreviewFromLightElement(element, resolvedThumbsRoot),
    })),
    [resolvedThumbsRoot, results],
  );

  // The recent elements are grouped into dynamic date sections (Today ·
  // Yesterday · Past 7 days · …). Rows keep their flat index — keyboard
  // navigation and the active row are blind to section boundaries. What is
  // grouped is the rows of the empty text's answer, not the rows on screen
  // while the field is empty: a search answer standing until the recent
  // elements arrive is in the order of relevance, not of time, and stays
  // ungrouped.
  const recentGroups = useMemo(() => {
    if (settledQueryKey !== "") return null;
    const indexed = rows.map((entry, index) => ({ ...entry, index }));
    return groupByRecency(indexed, (entry) => entry.element.saved_at, new Date());
  }, [rows, settledQueryKey]);

  const activeElement = results?.[activeIndex] ?? null;

  // A new set of rows starts at the top of the list, before it is painted.
  useLayoutEffect(() => {
    if (rowsReplacedSequence === 0 || !listRef.current) return;
    listRef.current.scrollTop = 0;
  }, [rowsReplacedSequence]);

  // The arrows keep the row they moved to in view. Only they scroll the list:
  // a row the pointer took is under the pointer already, and a scroll of the
  // list's own stops the scroll the person is making, momentum included.
  useEffect(() => {
    if (keyboardMoveSequence === 0) return;
    listRef.current
      ?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [keyboardMoveSequence]);

  const activeSlug = activeElement?.slug ?? null;
  useEffect(() => {
    if (!open || !activeSlug || !loadElementTags) return;
    if (tagsBySlug.has(activeSlug)) return;
    let cancelled = false;
    void loadElementTags([activeSlug])
      .then((loaded) => {
        if (cancelled) return;
        const tags = loaded.get(activeSlug);
        if (!tags) return;
        setTagsBySlug((current) => {
          const next = new Map(current);
          next.set(activeSlug, tags);
          return next;
        });
      })
      .catch((error) => {
        console.error("Search overlay tags load failed:", error);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSlug, loadElementTags, open, tagsBySlug]);

  const activeTags = activeSlug ? tagsBySlug.get(activeSlug) ?? null : null;

  // Optimistic local membership: the Collections row and the picker reflect
  // the toggle immediately; App invalidates its snapshots in the background.
  const applyTagsDelta = useCallback(
    (slug: string, tag: string, connected: boolean) => {
      setTagsBySlug((current) => {
        const existing = current.get(slug) ?? [];
        const next = new Map(current);
        next.set(
          slug,
          connected
            ? existing.includes(tag) ? existing : [...existing, tag]
            : existing.filter((t) => t !== tag),
        );
        return next;
      });
    },
    [],
  );

  const handleToggleTag = useCallback(
    async (slug: string, tag: string, hasTag: boolean): Promise<boolean> => {
      applyTagsDelta(slug, tag, !hasTag);
      const applied = (await onToggleTag?.(slug, tag, hasTag)) !== false;
      // Not made: the row shows the element as it is (SPEC_DEEP_AUDIT.md, Е6.3).
      if (!applied) applyTagsDelta(slug, tag, hasTag);
      return applied;
    },
    [applyTagsDelta, onToggleTag],
  );

  const handleCreateAndAssign = useCallback(
    (tag: string, elementSlug: string) => {
      applyTagsDelta(elementSlug, tag, true);
      void onCreateAndAssign?.(tag, elementSlug);
    },
    [applyTagsDelta, onCreateAndAssign],
  );

  const moveActiveIndex = useCallback(
    (delta: number) => {
      if (!results || results.length === 0) return;
      // The arrows take the active row from the pointer: its commands hide
      // until the pointer moves again.
      setPointerSlug(null);
      setActiveIndex((current) =>
        Math.min(results.length - 1, Math.max(0, current + delta)),
      );
      setKeyboardMoveSequence((current) => current + 1);
    },
    [results],
  );

  const handleInputKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      // ⌘K opens the active row's More menu, as on an element in the feed. The
      // menu takes the keyboard while open; ⌘K or Escape there closes it.
      if (commandById("element-menu").matches?.(event.nativeEvent)) {
        if (!activeElement) return;
        event.preventDefault();
        setMoreMenuRequestSequence((current) => current + 1);
        return;
      }
      // ⌘↵ opens the active row in a new tab, ⇧⌘↵ in a new window, as ⌘-click
      // and ⇧⌘-click do (SPEC_KEYBOARD.md; decision of the user 02.12.2026).
      if (commandPressed("open-in-new-tab", event.nativeEvent) || commandPressed("open-in-new-window", event.nativeEvent)) {
        if (!currentQuerySettled || !activeElement) return;
        event.preventDefault();
        onOpenElement(activeElement, openPlaceOf(event));
        return;
      }
      // Other modified arrows/Enter stay global-shortcut candidates (system rule).
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        moveActiveIndex(1);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        moveActiveIndex(-1);
        return;
      }
      if (event.key !== "Enter") return;
      if (currentQuerySettled) {
        if (!activeElement) return;
        event.preventDefault();
        onOpenElement(activeElement);
        return;
      }
      // The rows on screen answer an older text: ask for this one now,
      // without the debounce, and open its first result when it lands.
      if (!queryReadyForSearch) return;
      event.preventDefault();
      pendingOpenRef.current = normalizedQuery;
      runSearch(isRecentMode ? null : normalizedQuery, { preserveActive: false });
    },
    [
      activeElement,
      currentQuerySettled,
      isRecentMode,
      moveActiveIndex,
      normalizedQuery,
      onOpenElement,
      queryReadyForSearch,
      runSearch,
    ],
  );

  useEffect(() => {
    if (!open || pendingOpenRef.current === null || !currentQuerySettled) return;
    if (pendingOpenRef.current !== normalizedQuery) return;
    pendingOpenRef.current = null;
    if (activeElement) onOpenElement(activeElement);
  }, [activeElement, currentQuerySettled, normalizedQuery, onOpenElement, open]);

  const menuRowPresent = menuSlug !== null && rows.some((entry) => entry.element.slug === menuSlug);

  const handleRowPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, index: number, slug: string) => {
      const last = lastPointerRef.current;
      if (last && last.x === event.clientX && last.y === event.clientY) return;
      lastPointerRef.current = { x: event.clientX, y: event.clientY };
      // An open row menu holds its row: the pointer on its way across other
      // rows moves nothing (SPEC_ELEMENT_STATES.md, С7.8).
      if (menuRowPresent) return;
      setActiveIndex(index);
      setPointerSlug(slug);
    },
    [menuRowPresent],
  );

  const releasePointerRow = useCallback(() => setPointerSlug(null), []);

  // A reopened overlay starts with the pointer elsewhere.
  useEffect(() => {
    if (!open) setPointerSlug(null);
  }, [open]);

  const handleRowMenuOpenChange = useCallback((slug: string, menuOpen: boolean) => {
    setMenuSlug((current) => (menuOpen ? slug : current === slug ? null : current));
  }, []);

  // A closed row menu hands the keyboard back to the search field, where the
  // arrows, Enter, ⌘K and Escape keep working.
  const handleRowMenuCloseAutoFocus = useCallback((event: Event) => {
    event.preventDefault();
    inputRef.current?.focus();
  }, []);

  const handleRequestRename = useCallback(
    (element: LightElement) => onRequestRename?.(element),
    [onRequestRename],
  );
  const handleRequestDelete = useCallback(
    (slug: string) => onRequestDelete?.(slug),
    [onRequestDelete],
  );

  const handleClear = useCallback(() => {
    onQueryChange("");
    inputRef.current?.focus();
  }, [onQueryChange]);

  const showCount =
    !isRecentMode && queryReadyForSearch && currentQuerySettled && results !== null;
  const resultCountLabel =
    results && resultHasMore ? `${results.length}+` : `${results?.length ?? 0}`;
  const showNoResults =
    !isRecentMode
    && queryReadyForSearch
    && currentQuerySettled
    && results !== null
    && results.length === 0;
  // Recent mode fails the same way: an error is not an empty answer.
  const queryError =
    queryReadyForSearch && failedQuery?.key === normalizedQuery ? failedQuery.message : null;

  // One row template for both modes; `index` is always the flat results
  // index, so the active row and arrow keys ignore section grouping. The row
  // itself (option, commands beside it, the active layer) is `ElementRow`.
  const renderResultRow = (
    { element, row, preview }: (typeof rows)[number],
    index: number,
  ) => {
    const isActive = index === activeIndex;
    const holdsMenu = menuRowPresent && element.slug === menuSlug;
    const actionsShown = holdsMenu || (isActive && element.slug === pointerSlug);
    // The commands overlay the row's end; the text stops short of them, and
    // the name, which keeps its place, only when it stands alone.
    const reservePx = actionsShown ? elementRowActionsReservePx(element) : 0;
    return (
      <ElementRow
        key={element.id}
        row={row}
        preview={preview}
        active={isActive}
        actionsReservePx={reservePx}
        onPointerMove={(event) => handleRowPointerMove(event, index, element.slug)}
        item={{
          as: "option",
          props: {
            id: searchOverlayOptionDomId(element.id),
            "aria-selected": isActive,
            onClick: (event) => onOpenElement(element, openPlaceOf(event)),
          },
        }}
        actions={(isActive || holdsMenu) && (
          <ElementRowActions
            element={element}
            vaultPath={vaultPath}
            tags={tags}
            currentTag={currentTag}
            visible={actionsShown}
            moreMenuRequestSequence={isActive ? moreMenuRequestSequence : 0}
            // Here ⌘K opens the menu of the row under the pointer: the
            // pointer and the arrows move one active row.
            moreMenuShortcut={commandById("element-menu").combo}
            onToggleTag={handleToggleTag}
            onCreateAndAssign={handleCreateAndAssign}
            onRequestRename={handleRequestRename}
            onRequestDelete={handleRequestDelete}
            onMenuOpenChange={handleRowMenuOpenChange}
            onMenuCloseAutoFocus={handleRowMenuCloseAutoFocus}
          />
        )}
      />
    );
  };

  const [menuContainer, setMenuContainer] = useState<HTMLDivElement | null>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
    >
      <DialogContent
        ref={setMenuContainer}
        showCloseButton={false}
        // Search is a panel, not a window, on the one scrim every layer over
        // the page shares (global.css, `.modal-scrim`; 16.10.2026).
        aria-describedby={undefined}
        // ⌘F and Find Elements open it at once at every level, the bottom
        // bar's button as the window does in Full; at Minimal and Off it
        // stands at once from the button too, as a command palette has no
        // motion (SPEC_MOTION_LEVELS.md, М6; global.css). Its scrim is named
        // for that rule.
        overlayProps={scrimHandedOver
          ? { "data-search-overlay-scrim": "", "data-scrim-handed-over": "" }
          : { "data-search-overlay-scrim": "" }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
          inputRef.current?.select();
        }}
        className={cn(
          "left-[50%] top-[12vh] translate-y-0",
          "flex h-[min(640px,76vh)] w-[min(960px,calc(100vw-4rem))] max-w-none flex-col sm:max-w-none",
          "gap-0 overflow-hidden bg-card p-0 text-card-foreground",
          "shadow-[0_4px_24px_rgba(0,0,0,0.12)] dark:shadow-[0_4px_24px_rgba(0,0,0,0.4)]",
        )}
        data-search-overlay
      >
        <DropdownMenuPortalContainerProvider container={menuContainer}>
        <DialogTitle className="sr-only">Search elements</DialogTitle>

        <div className="flex shrink-0 items-center gap-surface border-b border-border p-surface">
          <Input
            ref={inputRef}
            variant="ghost"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="Search elements…"
            className="h-row min-w-0 flex-1 rounded-0 px-plate"
            role="combobox"
            aria-expanded={rows.length > 0}
            aria-controls="search-overlay-listbox"
            aria-activedescendant={
              activeElement ? searchOverlayOptionDomId(activeElement.id) : undefined
            }
            {...SEARCH_INPUT_SUPPRESSION_PROPS}
          />
          {showCount && (
            <span
              className="shrink-0 px-1 text-sm text-tertiary-foreground"
              data-search-overlay-result-count=""
            >
              {resultCountLabel}
            </span>
          )}
          {query.length > 0 && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={handleClear}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-1 text-muted-foreground hover:bg-component-fill-hover hover:text-foreground focus-visible:bg-component-fill-hover focus-visible:text-foreground focus-visible:outline-none"
            >
              <X className="size-[13px]" />
            </button>
          )}
        </div>

        <div ref={bodyRef} className="flex min-h-0 flex-1" data-search-overlay-body="">
          <div
            ref={listRef}
            id="search-overlay-listbox"
            role="listbox"
            aria-label="Search results"
            className="min-w-0 flex-1 overflow-y-auto p-surface"
            // Rows that slide under a resting pointer, and a pointer gone
            // from the list, show no commands (SPEC_ELEMENT_STATES.md, С7.5).
            onPointerLeave={releasePointerRow}
            onWheel={releasePointerRow}
          >
            {showNoResults && (
              <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                No results
              </div>
            )}
            {queryError !== null && (
              <div
                role="alert"
                className="flex h-full flex-col items-center justify-center gap-1 px-4 text-center text-sm"
                data-search-overlay-error=""
              >
                <p className="text-destructive">Search failed. Press Enter to try again.</p>
                <p className="text-muted-foreground">{queryError}</p>
              </div>
            )}
            {recentGroups
              ? recentGroups.map((group) => (
                  // Keyed by its first row: a label can repeat in a list
                  // that is not newest first, and a key must not.
                  <div key={`section-${group.items[0]?.element.id ?? group.label}`} role="presentation">
                    {/* Dynamic date sections (Notion convention): the label
                        is derived from saved_at, never typed in. A row of
                        the list, its text at the rows' thumbnails. */}
                    <div
                      role="presentation"
                      className="flex h-row items-center px-plate text-sm text-muted-foreground"
                      data-search-overlay-recent-label=""
                    >
                      {group.label}
                    </div>
                    {group.items.map(({ element, row, preview, index }) =>
                      renderResultRow({ element, row, preview }, index),
                    )}
                  </div>
                ))
              : rows.map((entry, index) => renderResultRow(entry, index))}
          </div>

          {/* Two zones: the element, the feed's own element in its final hover
              state with nothing to press (SPEC_ELEMENT_STATES.md, С10), and the
              metadata panel, a bare MetadataRow list with no chrome of
              its own. Gone while the list would be narrower than it: the
              list then takes the whole body. */}
          {previewShown && (
            <div
              className="flex shrink-0 flex-col gap-4 overflow-y-auto border-l border-border p-4"
              style={{ width: SEARCH_OVERLAY_PREVIEW_WIDTH_PX }}
              data-search-overlay-preview-column=""
            >
              {activeElement && (
                <>
                  <div
                    role="button"
                    tabIndex={-1}
                    aria-label="Open element"
                    // A press target only: the search field keeps the
                    // overlay's focus look, so a press here draws no ring.
                    className="outline-none"
                    onClick={(event) => onOpenElement(activeElement, openPlaceOf(event))}
                    data-search-overlay-preview
                  >
                    <ReadOnlyElementPreview
                      element={activeElement}
                      vaultPath={vaultPath}
                      thumbsRootPath={thumbsRootPath}
                      width={288}
                      shadow="none"
                    />
                  </div>
                  <div
                    className="shrink-0"
                    data-search-overlay-metadata
                  >
                    <MetadataRow label="Date" spacing="compact">
                      <span className={cn(METADATA_VALUE_BASE_CLASSES, "truncate")}>
                        {new Date(activeElement.saved_at).toLocaleDateString("ru-RU", {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })}
                      </span>
                    </MetadataRow>
                    {activeElement.url && isSafeUrl(activeElement.url) && domainFromUrl(activeElement.url) && (
                      <MetadataRow label="Source" spacing="compact">
                        <MetadataLinkValue
                          value={domainFromUrl(activeElement.url)}
                          onClick={() => openLinkInBrowser(activeElement.url!)}
                        />
                      </MetadataRow>
                    )}
                    {activeElement.author && (
                      <MetadataRow label="Author" spacing="compact">
                        <span className={cn(METADATA_VALUE_BASE_CLASSES, "truncate")}>
                          {activeElement.author}
                        </span>
                      </MetadataRow>
                    )}
                    {activeTags && activeTags.length > 0 && (
                      <MetadataRow label="Collections" spacing="compact">
                        <span className={cn(METADATA_VALUE_BASE_CLASSES, "whitespace-normal")}>
                          {activeTags.join(", ")}
                        </span>
                      </MetadataRow>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
        </DropdownMenuPortalContainerProvider>
      </DialogContent>
    </Dialog>
  );
}
