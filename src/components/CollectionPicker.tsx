import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Plus } from "lucide-react";
import { QuantizedMenuScrollArea } from "@/components/QuantizedMenuScrollArea";
import {
  useCollectionNameCheck,
  useCollectionNameRefusal,
  type CollectionNameCheck,
} from "@/hooks/useCollectionNameRefusal";
import { SearchMenuInput } from "@/components/SearchMenuInput";
import type { TagCount } from "@/types";

/** A collection with its element count; `null` when the count is not known yet
 *  (the clipper while a space is being indexed). */
export type PickerTag = Omit<TagCount, "count"> & { count: number | null };
import { CONNECT_ACTION_BUTTON_CLASS, SIDEBAR_ROW_ACTION_BUTTON_PX } from "@/lib/appLayout";
import { collectionRefLabel } from "@/lib/collections";
import { isPrintableKeyboardKey } from "@/lib/keyboardTargets";
import { cn } from "@/lib/utils";

interface CollectionPickerProps {
  elementSlug: string;
  selectedTags: string[];
  tags: PickerTag[];
  currentTag?: string;
  onToggleTag: (slug: string, tag: string, hasTag: boolean) => MembershipAnswer;
  onCreateAndAssign: (tag: string, elementSlug: string) => void | Promise<unknown>;
  /** The check of a new collection's name as it is typed (Е6.2). */
  onCheckName?: CollectionNameCheck;
  /** Prevent parent menu typeahead from capturing keystrokes */
  stopKeyPropagation?: boolean;
  onRequestClose?: () => void;
  autoFocusSearch?: boolean;
  layout?: "menu" | "edge";
  className?: string;
}

interface BatchCollectionPickerProps {
  selectedSlugs: string[];
  tags: PickerTag[];
  tagLookup: ReadonlyMap<string, readonly string[]>;
  onBatchSetTag: (slugs: string[], tag: string, connected: boolean) => MembershipAnswer;
  onCreateAndAssign: (tag: string) => void | Promise<unknown>;
  /** The check of a new collection's name as it is typed (Е6.2). */
  onCheckName?: CollectionNameCheck;
  onRequestClose?: () => void;
}

type BatchMembershipState = "all" | "not-all";

/** What a membership change answers: a promise of `false` says the change
 *  was not made and the caller has said why; the picker then takes back the
 *  state it showed at once (SPEC_DEEP_AUDIT.md, Е6.1, Е6.3). */
export type MembershipAnswer = void | Promise<boolean | void>;

/** Why the typed name of a new collection is refused, under the field it is
 *  typed in, as an error under what it is about (DESIGN_SYSTEM.md, «Окна»,
 *  «Ошибка»). */
function PickerNameRefusal({ reason }: { reason: string }) {
  return (
    <p role="alert" className="mx-surface px-plate py-1.5 text-sm text-destructive" data-collection-picker-name-refusal="">
      {reason}
    </p>
  );
}

/** A row's count: a text with no plate, on the plate's inset from the row's
 *  edge, as the name on the other side. The slot it stands in is on the
 *  Connect button's inset, which is the button's own room above and below. */
const PICKER_COUNT_CLASS =
  "mr-[calc(var(--spacing-plate)-(var(--menu-row-height)-24px)/2)] text-sm text-muted-foreground";

export const COLLECTION_PICKER_CONTENT_CLASS =
  "flex flex-col overflow-hidden p-0";

export const COLLECTION_PICKER_INLINE_SURFACE_CLASS =
  "bg-card text-card-foreground flex flex-col overflow-hidden rounded-1 border p-0 shadow-md";

function applyPendingMembership(
  selectedTags: readonly string[],
  pendingStates: ReadonlyMap<string, boolean>,
): string[] {
  if (pendingStates.size === 0) return [...selectedTags];
  const next = new Set(selectedTags);
  for (const [tag, connected] of pendingStates) {
    if (connected) {
      next.add(tag);
    } else {
      next.delete(tag);
    }
  }
  return [...next];
}

function batchMembershipState(
  selectedSlugs: readonly string[],
  tagLookup: ReadonlyMap<string, readonly string[]>,
  pendingStates: ReadonlyMap<string, boolean>,
  tag: string,
): BatchMembershipState {
  const pendingConnected = pendingStates.get(tag);
  if (pendingConnected !== undefined) return pendingConnected ? "all" : "not-all";

  for (const slug of selectedSlugs) {
    if (!tagLookup.get(slug)?.includes(tag)) {
      return "not-all";
    }
  }
  return "all";
}

function closeKeyForSubmenuSide(side: string | null): string | null {
  if (side === "right") return "ArrowLeft";
  if (side === "left") return "ArrowRight";
  if (side === "bottom") return "ArrowUp";
  if (side === "top") return "ArrowDown";
  return null;
}

type MembershipInteractionMode = "keyboard" | "pointer";
type PointerPosition = {
  x: number;
  y: number;
  pointerId: number;
};

/**
 * Escape climbs the picker's layers, innermost first (user's decision of
 * 15.11.2026): a live query is the innermost state, so the first press only
 * clears it and the menu and its submenu stay open with the caret in the
 * field. With no query a picker with `onRequestClose` (the Connect submenu)
 * closes itself and gives the focus back to its parent item; one without it
 * leaves the press to the surface above, which closes its menu.
 *
 * Heard on the window ahead of every menu: Radix hears Escape on the
 * document before the picker's own handlers, and would close the whole menu
 * over a query. A press the picker takes goes no further. The path, not the
 * target, finds the picker: in the clipper's overlay it lies in Shadow DOM.
 */
function usePickerEscape(
  rootRef: RefObject<HTMLDivElement | null>,
  search: string,
  clearSearch: () => void,
  onRequestClose: (() => void) | undefined,
) {
  const stateRef = useRef({ search, clearSearch, onRequestClose });
  useLayoutEffect(() => {
    stateRef.current = { search, clearSearch, onRequestClose };
  });
  useEffect(() => {
    const view = rootRef.current?.ownerDocument.defaultView ?? window;
    const handle = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      const root = rootRef.current;
      if (!root || !event.composedPath().includes(root)) return;
      const state = stateRef.current;
      if (state.search) {
        event.preventDefault();
        event.stopPropagation();
        state.clearSearch();
        return;
      }
      if (state.onRequestClose) {
        event.preventDefault();
        event.stopPropagation();
        state.onRequestClose();
      }
    };
    view.addEventListener("keydown", handle, true);
    return () => view.removeEventListener("keydown", handle, true);
  }, [rootRef]);
}

function pointerPosition(event: ReactPointerEvent): PointerPosition {
  return {
    x: event.clientX,
    y: event.clientY,
    pointerId: event.pointerId,
  };
}

function isSamePointerPosition(
  first: PointerPosition | null,
  second: PointerPosition,
): boolean {
  return (
    first !== null &&
    first.pointerId === second.pointerId &&
    first.x === second.x &&
    first.y === second.y
  );
}

/**
 * Reusable tag picker UI: search + connection action list + create.
 * Used in both ContextMenu and DropdownMenu.
 */
export function CollectionPicker({
  elementSlug,
  selectedTags,
  tags,
  onToggleTag,
  onCreateAndAssign,
  onCheckName,
  stopKeyPropagation = false,
  onRequestClose,
  autoFocusSearch = true,
  layout = "menu",
  className,
}: CollectionPickerProps) {
  const [search, setSearch] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [interactionMode, setInteractionMode] = useState<MembershipInteractionMode>("keyboard");
  const [pendingMembership, setPendingMembership] = useState<{
    elementSlug: string;
    states: Map<string, boolean>;
  }>(() => ({ elementSlug, states: new Map() }));
  const inputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const lastPointerPositionRef = useRef<PointerPosition | null>(null);
  const blockedPointerPositionRef = useRef<PointerPosition | null>(null);
  usePickerEscape(rootRef, search, () => setSearch(""), onRequestClose);
  const selectedTagsKey = selectedTags.join("\0");
  const pendingStates = pendingMembership.elementSlug === elementSlug
    ? pendingMembership.states
    : new Map<string, boolean>();
  const optimisticTags = useMemo(
    () => applyPendingMembership(selectedTags, pendingStates),
    [pendingStates, selectedTags, selectedTagsKey],
  );

  useEffect(() => {
    setPendingMembership((current) => (
      current.elementSlug === elementSlug ? current : { elementSlug, states: new Map() }
    ));
  }, [elementSlug]);

  useEffect(() => {
    setPendingMembership((current) => {
      if (current.elementSlug !== elementSlug || current.states.size === 0) return current;
      let changed = false;
      const nextStates = new Map(current.states);
      for (const [tag, connected] of current.states) {
        if (selectedTags.includes(tag) === connected) {
          nextStates.delete(tag);
          changed = true;
        }
      }
      return changed ? { elementSlug, states: nextStates } : current;
    });
  }, [elementSlug, selectedTags, selectedTagsKey]);

  const lc = search.toLowerCase();
  const filtered = lc
    ? tags.filter((tc) => collectionRefLabel(tc.tag).toLowerCase().includes(lc))
    : tags;

  const trimmed = search.trim();
  const offersCreate = trimmed.length > 0 && filtered.length === 0;
  const nameCheck = useCollectionNameCheck(onCheckName);
  const nameRefusal = useCollectionNameRefusal(offersCreate ? trimmed : "", nameCheck);
  const canCreate = offersCreate && nameRefusal === null;
  const createActionIndex = filtered.length;
  const actionCount = filtered.length + (canCreate ? 1 : 0);
  const boundedActiveIndex =
    actionCount > 0 ? Math.min(activeIndex, actionCount - 1) : -1;
  const activeTag = boundedActiveIndex >= 0 && boundedActiveIndex < filtered.length
    ? filtered[boundedActiveIndex]
    : null;
  const createActive = canCreate && boundedActiveIndex === createActionIndex;
  const rowSize = layout === "edge" ? "clipper" : "default";
  const listRowCount = Math.max(actionCount, 1);

  useEffect(() => {
    setActiveIndex(0);
  }, [search]);

  useEffect(() => {
    if (actionCount === 0 && activeIndex !== 0) {
      setActiveIndex(0);
    } else if (actionCount > 0 && activeIndex > actionCount - 1) {
      setActiveIndex(actionCount - 1);
    }
  }, [activeIndex, actionCount]);

  useEffect(() => {
    if (interactionMode !== "keyboard" || boundedActiveIndex < 0) return;
    const tag = activeTag?.tag;
    if (!tag) return;
    rowRefs.current.get(tag)?.scrollIntoView?.({ block: "nearest" });
  }, [activeTag, boundedActiveIndex, interactionMode]);

  const toggleTag = (tag: string, hasTag: boolean) => {
    const nextConnected = !hasTag;
    setPendingMembership((current) => {
      const states = current.elementSlug === elementSlug
        ? new Map(current.states)
        : new Map<string, boolean>();
      states.set(tag, nextConnected);
      return { elementSlug, states };
    });
    void Promise.resolve(onToggleTag(elementSlug, tag, hasTag)).then((applied) => {
      if (applied !== false) return;
      // Not made: the row shows the element as it is (Е6.3), unless a later
      // press asked for something else meanwhile.
      setPendingMembership((current) => {
        if (current.elementSlug !== elementSlug || current.states.get(tag) !== nextConnected) return current;
        const states = new Map(current.states);
        states.delete(tag);
        return { elementSlug, states };
      });
    });
  };

  const createAndAssign = () => {
    if (!canCreate) return;
    setPendingMembership((current) => {
      const states = current.elementSlug === elementSlug
        ? new Map(current.states)
        : new Map<string, boolean>();
      states.set(trimmed, true);
      return { elementSlug, states };
    });
    void onCreateAndAssign(trimmed, elementSlug);
    setSearch("");
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // Escape is the window's listener's (usePickerEscape): it comes here
    // only when the picker leaves it to the surface above.
    if (event.key === "Escape") return;

    const submenuCloseKey = closeKeyForSubmenuSide(
      event.currentTarget
        .closest("[data-slot='dropdown-menu-sub-content']")
        ?.getAttribute("data-side") ?? null,
    );
    if (onRequestClose && event.key === submenuCloseKey) {
      event.preventDefault();
      event.stopPropagation();
      onRequestClose();
      return;
    }

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (actionCount > 0) {
        event.preventDefault();
        event.stopPropagation();
        blockedPointerPositionRef.current = lastPointerPositionRef.current;
        setInteractionMode("keyboard");
        setActiveIndex((current) => {
          const start = Math.min(current, actionCount - 1);
          if (event.key === "ArrowDown") {
            return (start + 1) % actionCount;
          }
          return (start - 1 + actionCount) % actionCount;
        });
      } else if (stopKeyPropagation) {
        event.stopPropagation();
      }
      return;
    }

    if (event.key === "Enter") {
      if (activeTag) {
        event.preventDefault();
        event.stopPropagation();
        toggleTag(activeTag.tag, optimisticTags.includes(activeTag.tag));
      } else if (createActive) {
        event.preventDefault();
        event.stopPropagation();
        createAndAssign();
      } else if (stopKeyPropagation) {
        event.stopPropagation();
      }
      return;
    }

    if (isPrintableKeyboardKey(event) && event.target !== inputRef.current) {
      event.preventDefault();
      event.stopPropagation();
      setSearch((current) => `${current}${event.key}`);
      inputRef.current?.focus();
      return;
    }

    if (stopKeyPropagation) {
      event.stopPropagation();
    }
  };

  const handleRowPointerMove = (
    event: ReactPointerEvent<HTMLDivElement>,
    rowIndex: number,
  ) => {
    const nextPointerPosition = pointerPosition(event);
    const blockedPointerPosition = blockedPointerPositionRef.current;
    lastPointerPositionRef.current = nextPointerPosition;

    if (isSamePointerPosition(blockedPointerPosition, nextPointerPosition)) {
      return;
    }

    blockedPointerPositionRef.current = null;
    if (boundedActiveIndex === rowIndex && interactionMode === "pointer") return;
    setInteractionMode("pointer");
    setActiveIndex(rowIndex);
  };

  const handleCreatePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!canCreate) return;
    const nextPointerPosition = pointerPosition(event);
    const blockedPointerPosition = blockedPointerPositionRef.current;
    lastPointerPositionRef.current = nextPointerPosition;

    if (isSamePointerPosition(blockedPointerPosition, nextPointerPosition)) {
      return;
    }

    blockedPointerPositionRef.current = null;
    if (createActive && interactionMode === "pointer") return;
    setInteractionMode("pointer");
    setActiveIndex(createActionIndex);
  };

  return (
    <div
      ref={rootRef}
      className={cn("flex min-h-0 flex-1 flex-col", className)}
      data-collection-picker=""
      onKeyDownCapture={handleKeyDown}
    >
      <SearchMenuInput
        ref={inputRef}
        autoFocus={autoFocusSearch}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search collections..."
        controlSize={layout === "edge" ? "clipper" : "default"}
        inputClassName={layout === "edge" ? "px-3" : undefined}
      />
      {offersCreate && nameRefusal !== null && <PickerNameRefusal reason={nameRefusal} />}

      {/* Tag list */}
      <QuantizedMenuScrollArea
        rowCount={listRowCount}
        rowSize={rowSize}
        className="min-h-0 flex-1"
        innerClassName="p-surface"
      >
        {filtered.map((tc, rowIndex) => {
          const hasTag = optimisticTags.includes(tc.tag);
          const isActive = rowIndex === boundedActiveIndex;
          const actionLabel = hasTag ? "Disconnect" : "Connect";
          const buttonVisible = hasTag || isActive;
          const title = collectionRefLabel(tc.tag);
          return (
            <div
              key={tc.tag}
              ref={(node) => {
                if (node) {
                  rowRefs.current.set(tc.tag, node);
                } else {
                  rowRefs.current.delete(tc.tag);
                }
              }}
              className={cn(
                // The trailing inset matches the button's vertical breathing
                // room ((row height − button height) / 2) so the action sits
                // evenly inside the row on both row sizes (menu and clipper).
                "flex h-[var(--menu-row-height)] w-full items-center gap-2 rounded-1 pl-plate pr-[calc((var(--menu-row-height)-24px)/2)] text-base",
                isActive && "state-active",
              )}
              data-collection-picker-row=""
              data-collection-picker-row-active={isActive ? "true" : undefined}
              data-collection-picker-interaction-mode={isActive ? interactionMode : undefined}
              onPointerMove={(event) => handleRowPointerMove(event, rowIndex)}
              onClick={() => toggleTag(tc.tag, hasTag)}
            >
              <span className="min-w-0 flex-1 truncate text-left text-foreground">
                {title}
              </span>
              <div
                className="relative flex h-6 shrink-0 items-center justify-end"
                // The button's room is there while the button is: at rest the
                // name goes up to the count.
                style={buttonVisible ? { width: SIDEBAR_ROW_ACTION_BUTTON_PX } : undefined}
              >
                {!buttonVisible && <span className={PICKER_COUNT_CLASS}>{tc.count}</span>}
                <button
                  type="button"
                  onPointerDown={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                  }}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    toggleTag(tc.tag, hasTag);
                  }}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                  }}
                  className={cn(
                    "absolute right-0", CONNECT_ACTION_BUTTON_CLASS,
                    buttonVisible ? "opacity-100" : "pointer-events-none opacity-0",
                    hasTag && isActive && "text-detach",
                  )}
                  style={{ width: SIDEBAR_ROW_ACTION_BUTTON_PX }}
                  aria-label={`${actionLabel} ${title}`}
                >
                  {hasTag ? (isActive ? "Disconnect" : "Connected") : "Connect"}
                </button>
              </div>
            </div>
          );
        })}

        {canCreate && (
          <button
            type="button"
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onPointerMove={handleCreatePointerMove}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              createAndAssign();
            }}
            className={cn(
              "flex h-[var(--menu-row-height)] w-full items-center gap-2 rounded-1 px-plate text-base font-normal text-foreground hover:state-active",
              createActive && "state-active",
            )}
            data-collection-picker-create=""
            data-collection-picker-create-active={createActive ? "true" : undefined}
          >
            <Plus className="size-[13px] shrink-0" />
            <span className="min-w-0 truncate">
              Create &ldquo;{trimmed}&rdquo;
            </span>
          </button>
        )}

        {filtered.length === 0 && !offersCreate && (
          <p className="flex h-[var(--menu-row-height)] items-center px-plate text-base text-muted-foreground">
            No collections
          </p>
        )}
      </QuantizedMenuScrollArea>
    </div>
  );
}

export function BatchCollectionPicker({
  selectedSlugs,
  tags,
  tagLookup,
  onBatchSetTag,
  onCreateAndAssign,
  onCheckName,
  onRequestClose,
}: BatchCollectionPickerProps) {
  const [search, setSearch] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [interactionMode, setInteractionMode] = useState<MembershipInteractionMode>("keyboard");
  const [pendingStates, setPendingStates] = useState<Map<string, boolean>>(() => new Map());
  const inputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const lastPointerPositionRef = useRef<PointerPosition | null>(null);
  const blockedPointerPositionRef = useRef<PointerPosition | null>(null);
  usePickerEscape(rootRef, search, () => setSearch(""), onRequestClose);

  const lc = search.toLowerCase();
  const filtered = lc
    ? tags.filter((tc) => collectionRefLabel(tc.tag).toLowerCase().includes(lc))
    : tags;
  const trimmed = search.trim();
  const offersCreate = trimmed.length > 0 && filtered.length === 0;
  const nameCheck = useCollectionNameCheck(onCheckName);
  const nameRefusal = useCollectionNameRefusal(offersCreate ? trimmed : "", nameCheck);
  const canCreate = offersCreate && nameRefusal === null;
  const createActionIndex = filtered.length;
  const actionCount = filtered.length + (canCreate ? 1 : 0);
  const boundedActiveIndex =
    actionCount > 0 ? Math.min(activeIndex, actionCount - 1) : -1;
  const activeTag = boundedActiveIndex >= 0 && boundedActiveIndex < filtered.length
    ? filtered[boundedActiveIndex]
    : null;
  const createActive = canCreate && boundedActiveIndex === createActionIndex;
  const listRowCount = Math.max(actionCount, 1);

  useEffect(() => {
    setActiveIndex(0);
  }, [search]);

  useEffect(() => {
    if (actionCount === 0 && activeIndex !== 0) {
      setActiveIndex(0);
    } else if (actionCount > 0 && activeIndex > actionCount - 1) {
      setActiveIndex(actionCount - 1);
    }
  }, [activeIndex, actionCount]);

  useEffect(() => {
    if (interactionMode !== "keyboard" || boundedActiveIndex < 0) return;
    const tag = activeTag?.tag;
    if (!tag) return;
    rowRefs.current.get(tag)?.scrollIntoView?.({ block: "nearest" });
  }, [activeTag, boundedActiveIndex, interactionMode]);

  const toggleTag = (tag: string) => {
    const membership = batchMembershipState(selectedSlugs, tagLookup, pendingStates, tag);
    const nextConnected = membership !== "all";
    setPendingStates((current) => {
      const next = new Map(current);
      next.set(tag, nextConnected);
      return next;
    });
    void Promise.resolve(onBatchSetTag(selectedSlugs, tag, nextConnected)).then((applied) => {
      if (applied !== false) return;
      // Not made: the row shows the selection as it is (Е6.1).
      setPendingStates((current) => {
        if (current.get(tag) !== nextConnected) return current;
        const next = new Map(current);
        next.delete(tag);
        return next;
      });
    });
  };

  const createAndAssign = () => {
    if (!canCreate) return;
    setPendingStates((current) => {
      const next = new Map(current);
      next.set(trimmed, true);
      return next;
    });
    void onCreateAndAssign(trimmed);
    setSearch("");
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // Escape is the window's listener's (usePickerEscape): it comes here
    // only when the picker leaves it to the surface above.
    if (event.key === "Escape") return;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (actionCount > 0) {
        event.preventDefault();
        event.stopPropagation();
        blockedPointerPositionRef.current = lastPointerPositionRef.current;
        setInteractionMode("keyboard");
        setActiveIndex((current) => {
          const start = Math.min(current, actionCount - 1);
          if (event.key === "ArrowDown") return (start + 1) % actionCount;
          return (start - 1 + actionCount) % actionCount;
        });
      }
      return;
    }

    if (event.key === "Enter") {
      if (activeTag) {
        event.preventDefault();
        event.stopPropagation();
        toggleTag(activeTag.tag);
      } else if (createActive) {
        event.preventDefault();
        event.stopPropagation();
        createAndAssign();
      }
      return;
    }

    if (isPrintableKeyboardKey(event) && event.target !== inputRef.current) {
      event.preventDefault();
      event.stopPropagation();
      setSearch((current) => `${current}${event.key}`);
      inputRef.current?.focus();
      return;
    }

    event.stopPropagation();
  };

  const handleRowPointerMove = (
    event: ReactPointerEvent<HTMLDivElement>,
    rowIndex: number,
  ) => {
    const nextPointerPosition = pointerPosition(event);
    const blockedPointerPosition = blockedPointerPositionRef.current;
    lastPointerPositionRef.current = nextPointerPosition;

    if (isSamePointerPosition(blockedPointerPosition, nextPointerPosition)) {
      return;
    }

    blockedPointerPositionRef.current = null;
    if (boundedActiveIndex === rowIndex && interactionMode === "pointer") return;
    setInteractionMode("pointer");
    setActiveIndex(rowIndex);
  };

  const handleCreatePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!canCreate) return;
    const nextPointerPosition = pointerPosition(event);
    const blockedPointerPosition = blockedPointerPositionRef.current;
    lastPointerPositionRef.current = nextPointerPosition;

    if (isSamePointerPosition(blockedPointerPosition, nextPointerPosition)) {
      return;
    }

    blockedPointerPositionRef.current = null;
    if (createActive && interactionMode === "pointer") return;
    setInteractionMode("pointer");
    setActiveIndex(createActionIndex);
  };

  return (
    <div
      ref={rootRef}
      className="flex min-h-0 flex-1 flex-col"
      data-batch-collection-picker=""
      data-collection-picker=""
      onKeyDownCapture={handleKeyDown}
    >
      <SearchMenuInput
        ref={inputRef}
        autoFocus
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Search collections..."
      />
      {offersCreate && nameRefusal !== null && <PickerNameRefusal reason={nameRefusal} />}

      <QuantizedMenuScrollArea
        rowCount={listRowCount}
        className="min-h-0 flex-1"
        innerClassName="p-surface"
      >
        {filtered.map((tc, rowIndex) => {
          const membership = batchMembershipState(selectedSlugs, tagLookup, pendingStates, tc.tag);
          const isActive = rowIndex === boundedActiveIndex;
          const actionLabel = membership === "all" ? "Disconnect" : "Connect";
          const buttonVisible = membership === "all" || isActive;
          const title = collectionRefLabel(tc.tag);

          return (
            <div
              key={tc.tag}
              ref={(node) => {
                if (node) {
                  rowRefs.current.set(tc.tag, node);
                } else {
                  rowRefs.current.delete(tc.tag);
                }
              }}
              className={cn(
                "flex h-[var(--menu-row-height)] w-full items-center gap-2 rounded-1 pl-plate pr-[calc((var(--menu-row-height)-24px)/2)] text-base",
                isActive && "state-active",
              )}
              data-batch-collection-row=""
              data-batch-collection-row-state={membership}
              data-collection-picker-row=""
              data-collection-picker-row-active={isActive ? "true" : undefined}
              data-collection-picker-interaction-mode={isActive ? interactionMode : undefined}
              onPointerMove={(event) => handleRowPointerMove(event, rowIndex)}
              onClick={() => toggleTag(tc.tag)}
            >
              <span className="min-w-0 flex-1 truncate text-left text-foreground">
                {title}
              </span>
              <div
                className="relative flex h-6 shrink-0 items-center justify-end"
                // The button's room is there while the button is: at rest the
                // name goes up to the count.
                style={buttonVisible ? { width: SIDEBAR_ROW_ACTION_BUTTON_PX } : undefined}
              >
                {!buttonVisible && <span className={PICKER_COUNT_CLASS}>{tc.count}</span>}
                <button
                  type="button"
                  onPointerDown={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                  }}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    toggleTag(tc.tag);
                  }}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                  }}
                  className={cn(
                    "absolute right-0", CONNECT_ACTION_BUTTON_CLASS,
                    buttonVisible ? "opacity-100" : "pointer-events-none opacity-0",
                    membership === "all" && isActive && "text-detach",
                  )}
                  style={{ width: SIDEBAR_ROW_ACTION_BUTTON_PX }}
                  aria-label={`${actionLabel} ${title}`}
                >
                  {membership === "all" ? (isActive ? "Disconnect" : "Connected") : "Connect"}
                </button>
              </div>
            </div>
          );
        })}

        {canCreate && (
          <button
            type="button"
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onPointerMove={handleCreatePointerMove}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              createAndAssign();
            }}
            className={cn(
              "flex h-[var(--menu-row-height)] w-full items-center gap-2 rounded-1 px-plate text-base font-normal text-foreground hover:state-active",
              createActive && "state-active",
            )}
            data-collection-picker-create=""
            data-collection-picker-create-active={createActive ? "true" : undefined}
          >
            <Plus className="size-[13px] shrink-0" />
            <span className="min-w-0 truncate">
              Create &ldquo;{trimmed}&rdquo;
            </span>
          </button>
        )}

        {filtered.length === 0 && !offersCreate && (
          <p className="flex h-[var(--menu-row-height)] items-center px-plate text-base text-muted-foreground">
            No collections
          </p>
        )}
      </QuantizedMenuScrollArea>
    </div>
  );
}
