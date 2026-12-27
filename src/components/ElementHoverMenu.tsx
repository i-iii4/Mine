import { commandById } from "@/lib/commandRegistry";
import {
  cloneElement,
  memo,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type Ref,
} from "react";
import type { ComponentProps } from "react";
import { MoreHorizontal, Plus, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTopChromeTriggerInteraction } from "@/hooks/useTopChromeTriggerInteraction";
import { useCommandOverrides } from "@/hooks/useCommandOverrides";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { IndexedElement, LightElement, MenuAction, MenuAnswer, MenuOpener, MenuSpec, MenuWidgetAction, TagCount } from "@/types";
import { collectionRefLabel } from "@/lib/collections";
import { isSafeUrl } from "@/lib/assets";
import { MenuSpecView, menuSurfaceClass, type MenuDispatch } from "./MenuSpecView";
import { openLinkInBrowser } from "@/lib/systemActions";
import { useElementMembership } from "@/hooks/useElementMembership";
import { useCollectionNameCheck, type CollectionNameCheck } from "@/hooks/useCollectionNameRefusal";
import { ElementCollectionsContext, useCollectionOrder } from "@/lib/elementCollections";
import { openPlaceOf } from "@/lib/openPlace";
import { EDGE_FADE_WIDTH, createRightFadeMaskStyle } from "@/lib/edgeFade";
import { noFocusBackAfterPress, onPointerOffMenus, pointerIsOnMenu, useContextMenuPresence, useMenuGuard } from "@/lib/openMenus";
import { editorTableMenu, subscribeEditorTableMenu } from "@/lib/editorTableMenu";
import {
  elementConnectSpec,
  elementHasText,
  elementMediaFiles,
  elementMenuItemId,
  elementMenuSpec,
  elementMenuTableCommand,
  runElementMenuItem,
  type ElementMenuTableCommand,
} from "@/lib/elementMenuEntries";
import type { MediaCopyNote } from "@/lib/openElementMenus";
import { COPY_LARGEST_NOTE, useMediaFilesCopy, type MediaFilesCopy } from "@/hooks/useMediaFilesCopy";
import { copyToSpace, copyToSpaceId, otherSpaces, useOtherSpaces, type SpaceTarget } from "@/lib/spaceCopy";
import { OpenElementElsewhereContext, type OpenElementElsewhere } from "@/lib/openPlace";
import { menuPlateOf } from "@/lib/floatingLayer";
import { lastInputIsKey } from "@/lib/motionInput";
import { currentInputAt, type MenuPanelSession } from "@/lib/menuPanelSource";
import { usePanelMenu } from "@/hooks/usePanelMenu";

interface ElementMenuActionsProps<TElement extends LightElement | IndexedElement> {
  element: TElement;
  vaultPath: string;
  tags: TagCount[];
  currentTag?: string;
  onToggleTag: (slug: string, tag: string, hasTag: boolean) => void;
  onCreateAndAssign: (tag: string, elementSlug: string) => void;
  onRequestRename: (element: TElement) => void;
  onRequestDelete: (slug: string) => void;
}

interface ElementMoreMenuProps<TElement extends LightElement | IndexedElement> extends ElementMenuActionsProps<TElement> {
  className?: string;
  onOpenChange?: (open: boolean) => void;
  openRequestSequence?: number;
  topChromeInteraction?: boolean;
  triggerVariant?: ComponentProps<typeof Button>["variant"];
  triggerSize?: ComponentProps<typeof Button>["size"];
  /** The keystroke that opens this menu, shown in the trigger's tooltip. */
  triggerShortcut?: string;
  /** Where focus goes when the menu closes; the trigger by default. A search
   *  result row sends it back to the search field. */
  onCloseAutoFocus?: ComponentProps<typeof DropdownMenuContent>["onCloseAutoFocus"];
  /** The plate the menu comes out of, when it is not the trigger. */
  plateOf?: ComponentProps<typeof DropdownMenuContent>["plateOf"];
}

interface ElementPointMenuProps<TElement extends LightElement | IndexedElement> extends ElementMenuActionsProps<TElement> {
  x: number;
  y: number;
  openRequestSequence: number;
  onOpenChange?: (open: boolean) => void;
}

/** Copy Media of the open menu: what it says under its row, and the copy. */
interface ElementMenuCopy {
  copyNote: MediaCopyNote | null;
  onCopyMedia: (mediaRefs: readonly string[]) => void;
}

interface ElementMenuDropdownContentProps<TElement extends LightElement | IndexedElement>
  extends ElementMenuActionsProps<TElement>, ElementMenuCopy {
  menuOpen: boolean;
  /** The menu stands at a point, its corner on it, not off a button's plate. */
  anchor?: ComponentProps<typeof DropdownMenuContent>["anchor"];
  onCloseAutoFocus?: ComponentProps<typeof DropdownMenuContent>["onCloseAutoFocus"];
  plateOf?: ComponentProps<typeof DropdownMenuContent>["plateOf"];
  onKeyDownCapture?: (event: ReactKeyboardEvent) => void;
}

type ElementHoverMenuProps = ElementMenuActionsProps<LightElement>;
type ElementHoverMenuPropsWithState = ElementHoverMenuProps & {
  openMoreMenuRequestSequence?: number;
  hoverEnabled?: boolean;
  /// Whether a <video> sits under these controls. Only then do they need a
  /// compositing layer of their own — see the comment at the More button.
  videoUnderneath?: boolean;
  /// The keyboard's element shows the chord of its menu at the end of the top row.
  menuBadge?: ElementMenuBadgeCommand | null;
  /// The element lifts (SPEC_ELEMENT_STATES.md, С8): only then does a row of its
  /// collections rise with it. In `media-only` no element lifts, and hover
  /// brings up the top buttons alone (SPEC_FEED_DISPLAY.md, Д31).
  lifts?: boolean;
  /// The keyboard's element lifts as on hover and shows its collections' names,
  /// with no buttons (SPEC_ELEMENT_STATES.md, С8.5).
  keyboardLift?: boolean;
  /// The pointer has arrived on this element (С8.6).
  hoverArmed?: boolean;
  /// A right click's menu holds the element's hover look (С7.8): the buttons
  /// show as under the pointer.
  menuHeld?: boolean;
  onKeyboardMoreMenuOpenChange?: (open: boolean) => void;
  onInteractiveOpenChange?: (open: boolean) => void;
  onInteractionStart?: () => void;
  /// A pointer-opened menu holds the bottom row shown, and the element's lift
  /// with it (SPEC_ELEMENT_STATES.md, С8).
  onActionsPinnedChange?: (pinned: boolean) => void;
};

/// The menu ⌘K opens on the keyboard's element, one element's or the selection's.
export type ElementMenuBadgeCommand = "element-menu" | "batch-menu";

/// The plate the keyboard's menu comes out of (SPEC_ELEMENT_STATES.md, С8.8; user's
/// decision of 05.11.2026), found from the menu's trigger.
export function menuBadgeNodeOf(trigger: HTMLElement): HTMLElement | null {
  return trigger.closest("[data-feed-grid-item]")?.querySelector<HTMLElement>("[data-feed-grid-action-badge]") ?? null;
}

/// The chord that opens the focused element's menu, as the registry holds it now:
/// a rebind in Settings relabels the badge at once (SPEC_AUDIT_FIXES.md, Ф11).
function ElementMenuBadge({ command, videoUnderneath }: { command: ElementMenuBadgeCommand; videoUnderneath: boolean }) {
  useCommandOverrides();
  return (
    <div
      aria-hidden="true"
      className={cn("flex h-6 items-center rounded-1 bg-component-fill px-[1ch] font-sans text-sm font-semibold text-foreground", videoUnderneath && "transform-gpu")}
      data-feed-grid-action-badge=""
    >
      {commandById(command).combo}
    </div>
  );
}

/// The element's collections in its bottom row, left-aligned, as
/// plain clickable text: no plate, no outline. A name opens its collection.
/// The order is always the sidebar's manual one, read from the live list the
/// sidebar draws, so a reorder there shows here at once; a collection the
/// list does not hold goes last. Names past the row's end dissolve into the
/// edge before the plus, the sidebar strip's fade. An element preview shows the
/// same row `readOnly`: the names as text, nothing to press
/// (SPEC_ELEMENT_STATES.md, С10).
export function ElementCollectionsRow({
  collections,
  order,
  readOnly = false,
}: {
  collections: readonly string[];
  /** The sidebar's collections in their manual order. */
  order: readonly TagCount[];
  readOnly?: boolean;
}) {
  const navigation = useContext(ElementCollectionsContext);
  const ordered = useMemo(() => {
    const rank = new Map(order.map((entry, index) => [entry.tag, index]));
    return [...collections].sort(
      (a, b) => (rank.get(a) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b) ?? Number.MAX_SAFE_INTEGER),
    );
  }, [collections, order]);
  return (
    <div
      className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden"
      style={COLLECTIONS_ROW_FADE_STYLE}
      data-element-collections-row=""
    >
      {ordered.length === 0 && (
        // An element in no collection says so, in the quietest interface tone.
        <span className="whitespace-nowrap font-mono text-sm text-tertiary-foreground" data-element-no-collections="">
          No collections
        </span>
      )}
      {ordered.map((tag) => readOnly ? (
        <span key={tag} className={COLLECTION_NAME_CLASS} data-element-collection-name={tag}>
          {collectionRefLabel(tag)}
        </span>
      ) : (
        <button
          key={tag}
          type="button"
          className={cn(
            COLLECTION_NAME_CLASS,
            "bg-transparent p-0 outline-0 hover:text-foreground focus-visible:text-foreground",
          )}
          data-element-collection-pill={tag}
          // ⌘ opens the collection in a new tab, ⇧⌘ in a new window (В82).
          onClick={(event) => navigation?.open(tag, openPlaceOf(event))}
        >
          {collectionRefLabel(tag)}
        </button>
      ))}
    </div>
  );
}

/// A collection's name in the row: interface text, quiet.
const COLLECTION_NAME_CLASS = "shrink-0 whitespace-nowrap font-mono text-sm font-normal text-muted-foreground";

/// The row's right edge fades over the shared edge width (lib/edgeFade.ts).
const COLLECTIONS_ROW_FADE_STYLE = createRightFadeMaskStyle(EDGE_FADE_WIDTH, 0);

function stopProp(e: React.MouseEvent | React.PointerEvent) {
  e.stopPropagation();
}

/** The element menu's chord from the command registry, rebinding included. */
function isCommandK(event: ReactKeyboardEvent): boolean {
  return commandById("element-menu").matches?.(event.nativeEvent) ?? false;
}

/** The feed element's `···` and ⌘K menus open off their plate by the one rule
 *  of a button's menu (SPEC_MENU_WINDOW.md, МО7). */
const PLATE_OPENER: MenuOpener = { kind: "plate" };
const POINT_OPENER: MenuOpener = { kind: "point" };

/** What an element menu acts on: the element's own menu props and the app's check
 *  of a new collection's name. */
type ElementPanelOptions<TElement extends LightElement | IndexedElement> = ElementMenuActionsProps<TElement> & {
  checkName: CollectionNameCheck | undefined;
  onCopyMedia: (mediaRefs: readonly string[]) => void;
  /** The tab's opening elsewhere, or none outside a tab's page. */
  onOpenElsewhere?: OpenElementElsewhere | null;
};

/** What Connect's picker acts on: the element and its collections' handlers. */
type ElementPickerTarget = Pick<ElementPanelOptions<LightElement | IndexedElement>, "element" | "onToggleTag" | "onCreateAndAssign" | "checkName">;

/** Which of the element's menus: the whole menu of `More`, the right click and
 *  ⌘K, or Connect's picker alone, the element's `+`. */
type ElementMenuKind = "menu" | "connect";

/** The commands of no table: one empty list, so the menu's description
 *  keeps its identity while no table is active. */
const NO_TABLE_COMMANDS: readonly ElementMenuTableCommand[] = [];

function knownMembership(element: LightElement | IndexedElement): string[] {
  return "tags" in element ? element.tags : element.collections;
}

function activeTableCommands(slug: string): readonly ElementMenuTableCommand[] {
  const table = editorTableMenu();
  return table?.slug === slug ? table.commands : NO_TABLE_COMMANDS;
}

/** The description of an element's menu (src/lib/elementMenuEntries.ts): the one
 *  the page's menu and the panel's draw. */
function elementSpec(
  kind: ElementMenuKind,
  { element, tags, currentTag }: Pick<ElementMenuActionsProps<LightElement | IndexedElement>, "element" | "tags" | "currentTag">,
  selectedTags: readonly string[],
  tableCommands: readonly ElementMenuTableCommand[],
  copyNote: MediaCopyNote | null,
  spaces: readonly SpaceTarget[] = otherSpaces(),
  opensElsewhere = false,
): MenuSpec {
  const picker = { element: element.slug, selected: selectedTags, tags, currentTag: currentTag ?? null };
  if (kind === "connect") return elementConnectSpec(picker);
  const disconnectFrom = currentTag && selectedTags.includes(currentTag) ? currentTag : null;
  return elementMenuSpec({
    hasUrl: element.url != null && isSafeUrl(element.url),
    hasText: elementHasText(element),
    hasMedia: elementMediaFiles(element).length > 0,
    copyNote,
    spaces,
    opensElsewhere,
    disconnectFrom,
    tableCommands,
    picker,
  });
}

/** The element menu as the menu panel opens it, with no note, and at its
 *  largest, with the note of a failed copy: the panel's frame is counted
 *  with it (SPEC_MENU_WINDOW.md, МО30). */
function elementPanelMenu(element: Pick<ElementMenuActionsProps<LightElement | IndexedElement>, "element" | "tags" | "currentTag">, byKey: boolean, opensElsewhere: boolean) {
  const selected = knownMembership(element.element);
  const table = activeTableCommands(element.element.slug);
  return {
    spec: elementSpec("menu", element, selected, table, null, otherSpaces(), opensElsewhere),
    largest: elementSpec("menu", element, selected, table, COPY_LARGEST_NOTE, otherSpaces(), opensElsewhere),
    byKey,
  };
}

/** Copy Media of an element menu: the copy closes `close`'s menu once done
 *  (useMediaFilesCopy, the same copy a media file's menu makes). */
function useElementMenuCopy(close: () => void): MediaFilesCopy {
  return useMediaFilesCopy(close);
}

/** Carry out what Connect's picker asks with the element's own handlers. */
async function actOnPicker({ element, onToggleTag, onCreateAndAssign, checkName }: ElementPickerTarget, action: MenuWidgetAction): Promise<MenuAnswer> {
  switch (action.kind) {
    case "toggle_collection": {
      // The feed's handler answers whether the change was made, as the
      // picker hears it.
      const made: unknown = await (onToggleTag(element.slug, action.collection, action.connected) as unknown);
      return { kind: "membership", made: typeof made === "boolean" ? made : null };
    }
    case "create_collection":
      await onCreateAndAssign(action.name, element.slug);
      return { kind: "done" };
    case "check_collection_name":
      return { kind: "name_refusal", reason: checkName ? await checkName(action.name) : null };
    // What another widget asks: one element's picker never does.
    default:
      return { kind: "done" };
  }
}

/** Carry out a choice made in an element's menu with the element's own handlers:
 *  the menu on the page and the menu in the panel both come here. */
async function actOnElement<TElement extends LightElement | IndexedElement>(options: ElementPanelOptions<TElement>, action: MenuAction): Promise<MenuAnswer> {
  const { element } = options;
  if (action.kind === "run") {
    // A copy of the element in another space (decision of 02.12.2026).
    const space = copyToSpaceId(action.id);
    if (space !== null) {
      void copyToSpace(space, [element.slug]);
      return { kind: "done" };
    }
    const tableCommand = elementMenuTableCommand(action.id);
    if (tableCommand !== null) {
      const table = editorTableMenu();
      if (table?.slug === element.slug) table.run(tableCommand);
      return { kind: "done" };
    }
    const item = elementMenuItemId(action.id);
    if (item !== null) {
      runElementMenuItem(item, {
        element,
        url: element.url != null && isSafeUrl(element.url) ? element.url : null,
        filePath: `${options.vaultPath}/${element.slug}.md`,
        onCopyMedia: options.onCopyMedia,
        onOpenElsewhere: options.onOpenElsewhere ?? undefined,
        currentTag: options.currentTag,
        onToggleTag: options.onToggleTag,
        onRequestRename: options.onRequestRename,
        onRequestDelete: options.onRequestDelete,
      });
    }
    return { kind: "done" };
  }
  // The element menu holds no choice of a value and no switch.
  if (action.kind !== "widget") return { kind: "done" };
  return actOnPicker(options, action.action);
}

/** The description of an element's menu as it stands now, following the element.
 *  While `open`, the element's file is read for its collections (Е6.12). */
function useElementSpec(
  kind: ElementMenuKind,
  { element, tags, currentTag }: Pick<ElementMenuActionsProps<LightElement | IndexedElement>, "element" | "tags" | "currentTag">,
  open: boolean,
  copyNote: MediaCopyNote | null,
): MenuSpec {
  // The collections the feed knows, then what the file says (Е6.12).
  const selectedTags = useElementMembership(element, open);
  // The commands of the table active in the element's editor (SPEC_EDITING.md,
  // Л9.8, Л16).
  const tableMenu = useSyncExternalStore(subscribeEditorTableMenu, editorTableMenu, () => null);
  const tableCommands = tableMenu?.slug === element.slug ? tableMenu.commands : NO_TABLE_COMMANDS;
  const spaces = useOtherSpaces();
  const opensElsewhere = useContext(OpenElementElsewhereContext) !== null;
  return useMemo(
    () => elementSpec(kind, { element, tags, currentTag }, selectedTags, tableCommands, copyNote, spaces, opensElsewhere),
    [kind, element, tags, currentTag, selectedTags, tableCommands, copyNote, spaces, opensElsewhere],
  );
}

/**
 * The element's menu in the panel follows the element: what the file says of its
 * collections once read (Е6.12), the editor's table coming or going. It
 * draws nothing on the page, and it does not own the menu: it only sends
 * what changed (МО42).
 */
function ElementMenuPanelUpdates({
  session,
  kind,
  element,
  tags,
  currentTag,
  copyNote,
}: { session: MenuPanelSession; kind: ElementMenuKind; copyNote: MediaCopyNote | null } & Pick<ElementMenuActionsProps<LightElement | IndexedElement>, "element" | "tags" | "currentTag">) {
  const spec = useElementSpec(kind, { element, tags, currentTag }, true, copyNote);
  const first = useRef(true);
  useEffect(() => {
    // The opening carried the first state already.
    if (first.current) {
      first.current = false;
      return;
    }
    session.update(spec);
  }, [session, spec]);
  return null;
}

/**
 * The element menu's entries on the page, to stand in a menu's surface: the
 * description the panel draws (`MenuSpecView`), its choices run with the
 * element's own handlers.
 */
function ElementMenuRows<TElement extends LightElement | IndexedElement>({
  menuOpen,
  onKeyDownCapture,
  onTableCommand,
  copyNote,
  ...element
}: ElementMenuActionsProps<TElement> & ElementMenuCopy & {
  menuOpen: boolean;
  onKeyDownCapture?: (event: ReactKeyboardEvent) => void;
  /** A command of the editor's table was chosen. */
  onTableCommand?: () => void;
}) {
  const spec = useElementSpec("menu", element, menuOpen, copyNote);
  const checkName = useCollectionNameCheck(undefined);
  const onOpenElsewhere = useContext(OpenElementElsewhereContext);
  // What a choice acts on when it comes: the props as they stand.
  const elementRef = useRef<ElementPanelOptions<TElement>>({ ...element, checkName, onOpenElsewhere });
  elementRef.current = { ...element, checkName, onOpenElsewhere };
  const onTableCommandRef = useRef(onTableCommand);
  onTableCommandRef.current = onTableCommand;
  const dispatch = useCallback<MenuDispatch>((action) => {
    if (action.kind === "run" && elementMenuTableCommand(action.id) !== null) onTableCommandRef.current?.();
    return actOnElement(elementRef.current, action);
  }, []);
  return <MenuSpecView spec={spec} dispatch={dispatch} open={menuOpen} onKeyDownCapture={onKeyDownCapture} />;
}

/** An element's menu on the page: the surface of a dropdown with the element
 *  menu's entries in it. */
function ElementMenuDropdownContent<TElement extends LightElement | IndexedElement>({
  menuOpen,
  onCloseAutoFocus,
  onKeyDownCapture,
  plateOf,
  anchor,
  ...element
}: ElementMenuDropdownContentProps<TElement>) {
  // After a command of the editor's table the editor keeps the focus it
  // takes (SPEC_EDITING.md, Л9.8).
  const tableCommandRan = useRef(false);
  const noteTableCommand = useCallback(() => {
    tableCommandRan.current = true;
  }, []);

  return (
    <DropdownMenuContent
      anchor={anchor}
      plateOf={plateOf}
      onCloseAutoFocus={(event) => {
        if (tableCommandRan.current) {
          tableCommandRan.current = false;
          event.preventDefault();
          return;
        }
        onCloseAutoFocus?.(event);
      }}
      onKeyDownCapture={onKeyDownCapture}
    >
      <ElementMenuRows {...element} menuOpen={menuOpen} onKeyDownCapture={onKeyDownCapture} onTableCommand={noteTableCommand} />
    </DropdownMenuContent>
  );
}

export function ElementMoreMenu<TElement extends LightElement | IndexedElement>({
  element,
  vaultPath,
  tags,
  currentTag,
  onToggleTag,
  onCreateAndAssign,
  onRequestRename,
  onRequestDelete,
  className,
  onOpenChange,
  openRequestSequence = 0,
  topChromeInteraction = false,
  triggerVariant = "default",
  triggerSize,
  triggerShortcut,
  onCloseAutoFocus,
  plateOf,
}: ElementMoreMenuProps<TElement>) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuOpenRef = useRef(false);
  const lastOpenRequestSequenceRef = useRef(0);
  // The button owns the menu it opens in the menu panel (МО41).
  const panel = usePanelMenu();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const checkName = useCollectionNameCheck(undefined);
  const closeRef = useRef<() => void>(() => undefined);
  // Copy Media closes the menu it was chosen in once the files are copied.
  const mediaCopy = useElementMenuCopy(() => closeRef.current());
  const { copy: onCopyMedia, turn: turnCopy } = mediaCopy;
  // What the panel's choices act on when they come: the props as they stand.
  const onOpenElsewhere = useContext(OpenElementElsewhereContext);
  const elementRef = useRef<ElementPanelOptions<TElement>>({ element, vaultPath, tags, currentTag, onToggleTag, onCreateAndAssign, onRequestRename, onRequestDelete, checkName, onCopyMedia, onOpenElsewhere });
  elementRef.current = { element, vaultPath, tags, currentTag, onToggleTag, onCreateAndAssign, onRequestRename, onRequestDelete, checkName, onCopyMedia, onOpenElsewhere };
  const plateOfRef = useRef(plateOf);
  plateOfRef.current = plateOf;
  // The button, whichever ref holds it: the chrome's trigger keeps its own.
  const triggerOfRef = useRef<() => HTMLButtonElement | null>(() => triggerRef.current);

  const updateMenuOpen = useCallback((open: boolean) => {
    const trigger = triggerOfRef.current();
    // Each opening and closing ends what a copy chosen before says.
    if (open !== menuOpenRef.current) turnCopy();
    if (open && !menuOpenRef.current && trigger !== null) {
      // The request leaves now, in the input's handler, before React draws
      // (SPEC_MENU_WINDOW.md, МО19). When the panel takes no menu now, the
      // page's own opens below.
      const element = elementRef.current;
      panel.open({
        anchor: (plateOfRef.current?.(trigger) ?? menuPlateOf(trigger)).getBoundingClientRect(),
        opener: PLATE_OPENER,
        menu: elementPanelMenu(element, lastInputIsKey(), Boolean(element.onOpenElsewhere)),
        onAction: (action) => actOnElement(elementRef.current, action),
        onClosed: () => closeRef.current(),
        contextMenu: false,
        eventAt: currentInputAt(),
      });
    } else if (!open) {
      panel.close();
    }
    menuOpenRef.current = open;
    setMenuOpen(open);
    onOpenChange?.(open);
  }, [onOpenChange, panel, turnCopy]);
  closeRef.current = () => updateMenuOpen(false);

  const topChromeTrigger = useTopChromeTriggerInteraction({
    deferPointerOpen: topChromeInteraction,
    onPointerOpen: () => updateMenuOpen(!menuOpenRef.current),
  });
  const chromeTriggerRef = topChromeTrigger.triggerProps.ref;
  triggerOfRef.current = () => (topChromeInteraction ? chromeTriggerRef.current : triggerRef.current);

  const handleMenuKeyDownCapture = useCallback((event: ReactKeyboardEvent) => {
    if (!isCommandK(event)) return;
    event.preventDefault();
    event.stopPropagation();
    updateMenuOpen(false);
  }, [updateMenuOpen]);

  useEffect(() => {
    if (openRequestSequence <= lastOpenRequestSequenceRef.current) return;
    lastOpenRequestSequenceRef.current = openRequestSequence;
    updateMenuOpen(!menuOpenRef.current);
  }, [openRequestSequence, updateMenuOpen]);

  const inPanel = menuOpen && panel.session !== null;
  return (
    <DropdownMenu
      open={menuOpen && panel.session === null}
      onOpenChange={updateMenuOpen}
      modal={false}
    >
      <DropdownMenuTrigger asChild>
        <Button
          variant={triggerVariant}
          size={triggerSize ?? (triggerVariant === "chrome" ? "chrome-icon" : "icon")}
          aria-label="Element actions"
          shortcut={triggerShortcut}
          className={className}
          {...(topChromeInteraction ? topChromeTrigger.triggerProps : { ref: triggerRef })}
          // The menu is open in the panel: the button looks as it does with
          // its menu open on the page.
          {...(inPanel ? { "data-state": "open", "aria-expanded": true } : {})}
        >
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <ElementMenuDropdownContent
        element={element}
        vaultPath={vaultPath}
        tags={tags}
        currentTag={currentTag}
        menuOpen={menuOpen && panel.session === null}
        onToggleTag={onToggleTag}
        onCreateAndAssign={onCreateAndAssign}
        onRequestRename={onRequestRename}
        onRequestDelete={onRequestDelete}
        copyNote={mediaCopy.note}
        onCopyMedia={onCopyMedia}
        // The caller's own rule for the focus wins over the top row's.
        onCloseAutoFocus={onCloseAutoFocus ?? (topChromeInteraction ? topChromeTrigger.handleCloseAutoFocus : undefined)}
        onKeyDownCapture={handleMenuKeyDownCapture}
        plateOf={plateOf}
      />
      {inPanel && panel.session !== null && (
        <ElementMenuPanelUpdates session={panel.session} kind="menu" element={element} tags={tags} currentTag={currentTag} copyNote={mediaCopy.note} />
      )}
    </DropdownMenu>
  );
}

export function ElementPointMenu<TElement extends LightElement | IndexedElement>({
  x,
  y,
  openRequestSequence,
  onOpenChange,
  element,
  vaultPath,
  tags,
  currentTag,
  onToggleTag,
  onCreateAndAssign,
  onRequestRename,
  onRequestDelete,
}: ElementPointMenuProps<TElement>) {
  const [menuOpen, setMenuOpen] = useState(true);
  const closeRef = useRef<() => void>(() => undefined);
  // Copy Media closes the menu it was chosen in once the files are copied.
  const mediaCopy = useElementMenuCopy(() => closeRef.current());
  const { turn: turnCopy } = mediaCopy;

  const updateMenuOpen = useCallback((open: boolean) => {
    turnCopy();
    setMenuOpen(open);
    onOpenChange?.(open);
  }, [onOpenChange, turnCopy]);
  closeRef.current = () => updateMenuOpen(false);

  useEffect(() => {
    turnCopy();
    setMenuOpen(true);
  }, [openRequestSequence, turnCopy]);

  // A right click opened it: a context menu in all but its anchor. The first
  // press outside only closes it, as every menu's (src/lib/openMenus.ts).
  useContextMenuPresence(menuOpen);

  // The menu's corner stands on the point of the click, with no offset, and
  // turns left at the page's right edge (SPEC_MENU_WINDOW.md, МО10, МО11,
  // МО69): the anchor is the point itself, a box of no size.
  return (
    <div
      className="fixed z-50 size-0"
      style={{ left: x, top: y }}
      data-element-point-menu-anchor=""
    >
      <DropdownMenu open={menuOpen} onOpenChange={updateMenuOpen} modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-hidden="true"
            tabIndex={-1}
            className="block size-0 min-h-0 min-w-0 border-0 bg-transparent p-0 opacity-0"
            data-element-point-menu-trigger=""
          />
        </DropdownMenuTrigger>
        <ElementMenuDropdownContent
          element={element}
          vaultPath={vaultPath}
          tags={tags}
          currentTag={currentTag}
          menuOpen={menuOpen}
          anchor="point"
          onToggleTag={onToggleTag}
          onCreateAndAssign={onCreateAndAssign}
          onRequestRename={onRequestRename}
          onRequestDelete={onRequestDelete}
          copyNote={mediaCopy.note}
          onCopyMedia={mediaCopy.copy}
          onCloseAutoFocus={(event) => event.preventDefault()}
        />
      </DropdownMenu>
    </div>
  );
}

/** The handle of `ElementPointMenuHost`. */
export interface ElementPointMenuHandle<TElement extends LightElement | IndexedElement = LightElement | IndexedElement> {
  /** Open `element`'s menu at `point` of the page. */
  open: (element: TElement, point: { x: number; y: number }) => void;
  /** Take the menu away. */
  close: () => void;
}

/**
 * The element menu at a point, the menu a right click opens: on the feed's
 * elements, and for a page's part that shows elements without the feed's own
 * menu, the graph and the sidebar's thumbnails. It stays mounted and
 * opens through its handle: in the menu panel when the menu mode is
 * `window`, the panel asked the moment `open` is called, else on the page,
 * the menu's corner on the point either way (SPEC_MENU_WINDOW.md, МО10).
 *
 * It owns the menu it opens in the panel (МО41), and it is there whether a
 * menu is open or not: React's trial run of its mount in StrictMode finds
 * no menu to close.
 */
export function ElementPointMenuHost<TElement extends LightElement | IndexedElement = LightElement | IndexedElement>({
  handleRef,
  onOpenChange,
  ...element
}: Omit<ElementMenuActionsProps<TElement>, "element"> & {
  handleRef: Ref<ElementPointMenuHandle<TElement>>;
  /** A menu opened here, or the one that was open closed. */
  onOpenChange?: (open: boolean) => void;
}) {
  type Target = { element: TElement; x: number; y: number; sequence: number };
  const [target, setTarget] = useState<Target | null>(null);
  // The open menu as the handle's calls see it, between renders too.
  const targetRef = useRef<Target | null>(null);
  const sequenceRef = useRef(0);
  const panel = usePanelMenu();
  const checkName = useCollectionNameCheck(undefined);
  const closeRef = useRef<() => void>(() => undefined);
  // Copy Media of the menu in the panel closes it once the files are copied;
  // the page's menu has its own (ElementPointMenu).
  const mediaCopy = useElementMenuCopy(() => closeRef.current());
  const { copy: onCopyMedia, turn: turnCopy } = mediaCopy;
  // What a choice acts on when it comes: the props as they stand.
  const onOpenElsewhere = useContext(OpenElementElsewhereContext);
  const elementRef = useRef({ ...element, checkName, onCopyMedia, onOpenElsewhere });
  elementRef.current = { ...element, checkName, onCopyMedia, onOpenElsewhere };
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  // The page's menu goes with its surface the moment it closes: the press
  // that closed it is still held to its end (src/lib/openMenus.ts).
  useMenuGuard();

  /** The menu `sequence` is over, or whichever is open with null. A word
   *  of an earlier menu leaves the open one alone. */
  const shut = useCallback((sequence: number | null) => {
    const current = targetRef.current;
    if (current === null || (sequence !== null && current.sequence !== sequence)) return;
    targetRef.current = null;
    turnCopy();
    setTarget(null);
    onOpenChangeRef.current?.(false);
  }, [turnCopy]);

  const { open: openInPanel, close: closeInPanel } = panel;
  useImperativeHandle(handleRef, () => ({
    open: (element, point) => {
      sequenceRef.current += 1;
      const sequence = sequenceRef.current;
      const now = { ...elementRef.current, element };
      turnCopy();
      // The page's menu opens below when the panel takes none, now or after
      // it refused: with no session the menu is drawn on the page.
      openInPanel({
        anchor: { x: point.x, y: point.y, width: 0, height: 0 },
        opener: POINT_OPENER,
        menu: elementPanelMenu(now, false, Boolean(now.onOpenElsewhere)),
        onAction: (action) => actOnElement({ ...elementRef.current, element }, action),
        onClosed: () => shut(sequence),
        contextMenu: true,
        eventAt: currentInputAt(),
      });
      const opened = { element, x: point.x, y: point.y, sequence };
      targetRef.current = opened;
      setTarget(opened);
      onOpenChangeRef.current?.(true);
    },
    close: () => {
      closeInPanel();
      shut(null);
    },
  }), [closeInPanel, openInPanel, shut, turnCopy]);
  closeRef.current = () => {
    closeInPanel();
    shut(null);
  };

  if (target === null) return null;
  if (panel.session !== null) {
    return <ElementMenuPanelUpdates session={panel.session} kind="menu" element={target.element} tags={element.tags} currentTag={element.currentTag} copyNote={mediaCopy.note} />;
  }
  return (
    <ElementPointMenu
      {...element}
      element={target.element}
      x={target.x}
      y={target.y}
      openRequestSequence={target.sequence}
      onOpenChange={(open) => {
        if (!open) shut(target.sequence);
      }}
    />
  );
}

export const ElementHoverMenu = memo(function ElementHoverMenu({
  element,
  vaultPath,
  tags,
  currentTag,
  onToggleTag,
  onCreateAndAssign,
  onRequestRename,
  onRequestDelete,
  openMoreMenuRequestSequence = 0,
  hoverEnabled = true,
  videoUnderneath = false,
  menuBadge = null,
  lifts = true,
  keyboardLift = false,
  hoverArmed = false,
  menuHeld = false,
  onKeyboardMoreMenuOpenChange,
  onInteractiveOpenChange,
  onInteractionStart,
  onActionsPinnedChange,
}: ElementHoverMenuPropsWithState) {
  // The element's hover controls (chosen 02.10.2026 from four versions tried
  // side by side): Source and More at the top right; the element's collections
  // and Connect as a plus in a row at the bottom, sliding out with the element's
  // lift (SPEC_ELEMENT_STATES.md, С8).
  const hasUrl = element.url != null && isSafeUrl(element.url);
  const [menuOpen, setMenuOpen] = useState(false);
  const [channelOpen, setChannelOpen] = useState(false);
  const [keyboardMenuOpen, setKeyboardMenuOpen] = useState(false);
  const lastOpenMoreMenuRequestSequenceRef = useRef(0);
  const keyboardMenuRequestPending =
    openMoreMenuRequestSequence > lastOpenMoreMenuRequestSequenceRef.current;
  const effectiveKeyboardMenuOpen = keyboardMenuOpen || keyboardMenuRequestPending;
  const anyMenuOpen = menuOpen || channelOpen;
  // A pointer-opened menu holds the element's hover state (С8); a keyboard one
  // does not.
  // A menu closing under the pointer keeps the hold until WebKit gives `:hover`
  // to what lay under it, or the element would drop and rise again (С7.8).
  const [heldPastClose, setHeldPastClose] = useState(false);
  const hoverActionsPinned = channelOpen || (menuOpen && !effectiveKeyboardMenuOpen) || heldPastClose || menuHeld;
  // The row keeps the keyboard's form while it fades out behind the element going
  // down, or a plus would flash on it; the end of that fade gives it back.
  const [keyboardRow, setKeyboardRow] = useState(false);
  if (keyboardLift && !keyboardRow) setKeyboardRow(true);
  // The pointer arriving on this element takes the row at once: it never fades.
  else if (!keyboardLift && keyboardRow && hoverArmed) setKeyboardRow(false);

  useEffect(() => {
    if (openMoreMenuRequestSequence <= lastOpenMoreMenuRequestSequenceRef.current) return;
    lastOpenMoreMenuRequestSequenceRef.current = openMoreMenuRequestSequence;
  }, [openMoreMenuRequestSequence]);

  useEffect(() => {
    onInteractiveOpenChange?.(anyMenuOpen);
  }, [anyMenuOpen, onInteractiveOpenChange]);

  useEffect(() => {
    onActionsPinnedChange?.(hoverActionsPinned);
  }, [hoverActionsPinned, onActionsPinnedChange]);

  useEffect(() => {
    if (!heldPastClose) return;
    return onPointerOffMenus(() => setHeldPastClose(false));
  }, [heldPastClose]);

  return (
    <>
      {/* Overlay — затенение при hover */}
      <div
        className={cn(
          "pointer-events-none absolute inset-0 z-[4] bg-[var(--element-hover-overlay)]",
          videoUnderneath && "transform-gpu",
          hoverEnabled && "group-hover:opacity-100",
          hoverActionsPinned ? "opacity-100" : "opacity-0",
        )}
        data-element-hover-overlay=""
        data-element-hover-enabled={hoverEnabled ? "true" : undefined}
      />

      {/* Source and More (···) at the top right. A layer of its own is load-bearing over
          video: WKWebView promotes <video> to its own compositing layer, and a
          plain positioned sibling loses to it in paint order despite the higher
          z-index — the button drew underneath feed videos.
          It is asked for only where that fight exists. Promoting these three
          layers on every element cost four times the memory and five times the
          rendering load, measured 20.08.2026: 1.3 GB and a third of a core at
          rest, against 320 MB and five per cent with them off. An element without
          video has nothing to lose the fight to. */}
      <div className="pointer-events-none absolute right-2 top-2 z-[5] flex items-center gap-1" data-element-top-row="">
      <div
        className={cn(
          // The element menu at the top right, the link's button to its left, and
          // the keyboard's chord after them.
          "pointer-events-none flex items-center gap-1",
          videoUnderneath && "transform-gpu",
          hoverEnabled && "group-hover:pointer-events-auto group-hover:opacity-100",
          // A menu ⌘K opened comes out of the chord alone: the buttons stay
          // hidden in keyboard use (SPEC_ELEMENT_STATES.md, С8.8).
          (anyMenuOpen && !effectiveKeyboardMenuOpen) || heldPastClose || menuHeld ? "pointer-events-auto opacity-100" : "opacity-0",
        )}
        data-element-hover-more-action=""
        data-element-hover-enabled={hoverEnabled ? "true" : undefined}
        onClick={stopProp}
        onPointerDown={stopProp}
      >
        {hasUrl && <ElementSourceButton url={element.url!} onPress={onInteractionStart} />}
        <ElementMoreMenu
          element={element}
          vaultPath={vaultPath}
          tags={tags}
          currentTag={currentTag}
          onToggleTag={onToggleTag}
          onCreateAndAssign={onCreateAndAssign}
          onRequestRename={onRequestRename}
          onRequestDelete={onRequestDelete}
          openRequestSequence={openMoreMenuRequestSequence}
          triggerVariant="raised"
          // No keystroke in its tooltip: ⌘K opens the menu of the element the
          // keyboard is on, not of the one under the pointer.
          triggerSize="icon-xs"
          // A menu ⌘K opened comes out of the chord's plate, the pointer's out
          // of the button (SPEC_ELEMENT_STATES.md, С8.8).
          plateOf={effectiveKeyboardMenuOpen ? menuBadgeNodeOf : undefined}
          onCloseAutoFocus={noFocusBackAfterPress}
          onOpenChange={(open) => {
            if (open) {
              if (keyboardMenuRequestPending) {
                setKeyboardMenuOpen(true);
                onKeyboardMoreMenuOpenChange?.(true);
              }
              onInteractionStart?.();
            } else {
              if (keyboardMenuOpen || keyboardMenuRequestPending) {
                onKeyboardMoreMenuOpenChange?.(false);
              } else if (pointerIsOnMenu()) {
                setHeldPastClose(true);
              }
              setKeyboardMenuOpen(false);
            }
            setMenuOpen(open);
          }}
        />
      </div>
      {menuBadge && <ElementMenuBadge command={menuBadge} videoUnderneath={videoUnderneath} />}
      </div>

      {/* The element's collections, left-aligned, and Connect as a plus at the
          right; the row rises with the element's lift (SPEC_ELEMENT_STATES.md, С8).
          It shows only where the element lifts: under the pointer, held by a menu
          the pointer opened, or on the keyboard's element, there as names alone,
          running to the element's right edge, where the row's own fade ends: there
          is no plus to stop at (С8.5, С8.9). An element that does not lift has no
          row: its plus stands alone below (SPEC_FEED_DISPLAY.md, Д31). */}
      {lifts && (
        <div
          className={cn(
            "pointer-events-none absolute bottom-2 left-2 z-[5] flex items-center gap-1",
            // As tall as with the plus, so the letters stand where the pointer's do.
            keyboardRow ? "right-0 h-6" : "right-2",
            hoverEnabled && "group-hover:pointer-events-auto group-hover:opacity-100",
            hoverActionsPinned ? "pointer-events-auto opacity-100" : keyboardLift ? "opacity-100" : "opacity-0",
          )}
          data-element-lift="tray"
          data-element-lift-gpu={videoUnderneath ? "" : undefined}
          data-element-hover-bottom-actions=""
          data-element-hover-enabled={hoverEnabled ? "true" : undefined}
          data-element-keyboard-row={keyboardRow ? "" : undefined}
          onClick={stopProp}
          onPointerDown={stopProp}
          onTransitionEnd={(event) => {
            if (keyboardRow && !keyboardLift && event.target === event.currentTarget && event.propertyName === "opacity") {
              setKeyboardRow(false);
            }
          }}
        >
          <ElementCollectionsRow collections={element.collections} order={tags} readOnly={keyboardRow} />
          {!keyboardRow && (
            <ElementConnectMenu
              element={element}
              tags={tags}
              currentTag={currentTag}
              onToggleTag={onToggleTag}
              onCreateAndAssign={onCreateAndAssign}
              className="ml-auto"
              onCloseAutoFocus={noFocusBackAfterPress}
              onOpenChange={(open) => {
                if (open) onInteractionStart?.();
                else if (pointerIsOnMenu()) setHeldPastClose(true);
                setChannelOpen(open);
              }}
            />
          )}
        </div>
      )}

      {/* An element that does not lift (`media-only`) shows Connect as a plus at
          its bottom right, with the top buttons and as they do: on hover and
          while a menu the pointer opened is up, never for the keyboard; no
          row, no names (SPEC_FEED_DISPLAY.md, Д31; user's decision of
          12.11.2026). */}
      {!lifts && (
        <div
          className={cn(
            "pointer-events-none absolute bottom-2 right-2 z-[5] flex items-center",
            videoUnderneath && "transform-gpu",
            hoverEnabled && "group-hover:pointer-events-auto group-hover:opacity-100",
            (anyMenuOpen && !effectiveKeyboardMenuOpen) || heldPastClose || menuHeld ? "pointer-events-auto opacity-100" : "opacity-0",
          )}
          data-element-hover-connect-action=""
          data-element-hover-enabled={hoverEnabled ? "true" : undefined}
          onClick={stopProp}
          onPointerDown={stopProp}
        >
          <ElementConnectMenu
            element={element}
            tags={tags}
            currentTag={currentTag}
            onToggleTag={onToggleTag}
            onCreateAndAssign={onCreateAndAssign}
            onCloseAutoFocus={noFocusBackAfterPress}
            onOpenChange={(open) => {
              if (open) onInteractionStart?.();
              else if (pointerIsOnMenu()) setHeldPastClose(true);
              setChannelOpen(open);
            }}
          />
        </div>
      )}
    </>
  );
});

/// What the feed's lift had brought up on an element taken from under the
/// pointer, as `ElementHoverMenu` stands on it: the top buttons, and the row of
/// collections with its plus, or the plus alone where the element does not lift.
/// It is seen while the dragged element is held raised and goes down with it
/// (src/styles/dragView.css; SPEC_ELEMENT_STATES.md, С10.5). Nothing in it can
/// be pressed.
export function ElementRaisedParts({ element, lifts }: { element: LightElement; lifts: boolean }) {
  const order = useCollectionOrder();
  const plus = <Button variant="raised" size="icon-xs" className="ml-auto"><Plus aria-hidden="true" /></Button>;
  return (
    <div aria-hidden="true" inert>
      <div className="absolute right-2 top-2 z-[5] flex items-center gap-1 opacity-0" data-element-hover-more-action="">
        {element.url != null && isSafeUrl(element.url) && <ElementSourceButton url={element.url} />}
        <Button variant="raised" size="icon-xs"><MoreHorizontal /></Button>
      </div>
      {lifts ? (
        <div className="absolute bottom-2 left-2 right-2 z-[5] flex items-center gap-1 opacity-0" data-element-lift="tray">
          <ElementCollectionsRow collections={element.collections} order={order} readOnly />
          {plus}
        </div>
      ) : (
        <div className="absolute bottom-2 right-2 z-[5] flex items-center opacity-0" data-element-hover-connect-action="">{plus}</div>
      )}
    </div>
  );
}

/// The element's way out to its source: the link opens in the browser. The
/// element's top row and a search result row show the same button.
export function ElementSourceButton({ url, onPress }: { url: string; onPress?: () => void }) {
  return (
    <Button
      variant="raised"
      size="icon-xs"
      aria-label="Source"
      // Leaves the app for the browser: the one case that keeps the
      // pointing hand under the native cursor contract.
      className="cursor-pointer"
      onClick={() => {
        onPress?.();
        openLinkInBrowser(url);
      }}
    >
      <ExternalLink aria-hidden="true" />
    </Button>
  );
}

/// Connect with the collection picker: the element's plus by default, or the
/// button given as its child (the open element's `Connect`). The element's bottom
/// row, an element row of a list (search, Related notes) and the open element show
/// the same menu, the picker as a list under a search field
/// (`elementConnectSpec`), in the menu panel when the menu mode is `window`.
export function ElementConnectMenu({
  element,
  tags,
  currentTag,
  onToggleTag,
  onCreateAndAssign,
  className,
  onOpenChange,
  onCloseAutoFocus,
  children,
}: Pick<ElementMenuActionsProps<LightElement | IndexedElement>, "element" | "tags" | "currentTag" | "onToggleTag" | "onCreateAndAssign"> & {
  className?: string;
  onOpenChange?: (open: boolean) => void;
  /** Where focus goes when the picker closes; the button by default. */
  onCloseAutoFocus?: ComponentProps<typeof DropdownMenuContent>["onCloseAutoFocus"];
  /** The button that opens the picker, in place of the element's plus. */
  children?: ReactElement<Record<string, unknown>>;
}) {
  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  // The button owns the menu it opens in the menu panel (МО41).
  const panel = usePanelMenu();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const checkName = useCollectionNameCheck(undefined);
  // What the picker's choices act on when they come: the props as they stand.
  const targetRef = useRef<ElementPickerTarget & Pick<ElementMenuActionsProps<LightElement | IndexedElement>, "tags" | "currentTag">>({ element, tags, currentTag, onToggleTag, onCreateAndAssign, checkName });
  targetRef.current = { element, tags, currentTag, onToggleTag, onCreateAndAssign, checkName };
  const closeRef = useRef<() => void>(() => undefined);
  const onPage = open && panel.session === null;
  // The picker shows the element's collections ticked: the feed's, then what
  // the file says when it opens (Е6.12).
  const spec = useElementSpec("connect", { element, tags, currentTag }, onPage, null);
  // The picker is the whole menu: its widget's asks are its only choices.
  const act = useCallback(
    (action: MenuAction): Promise<MenuAnswer> =>
      action.kind === "widget" ? actOnPicker(targetRef.current, action.action) : Promise.resolve({ kind: "done" }),
    [],
  );

  const updateOpen = useCallback((next: boolean) => {
    if (next && !openRef.current && triggerRef.current !== null) {
      // Asked for now, in the input's handler (SPEC_MENU_WINDOW.md, МО19).
      // When the panel takes no menu now, the page's own opens below.
      const target = targetRef.current;
      panel.open({
        anchor: menuPlateOf(triggerRef.current).getBoundingClientRect(),
        opener: PLATE_OPENER,
        menu: { spec: elementSpec("connect", target, knownMembership(target.element), NO_TABLE_COMMANDS, null), byKey: lastInputIsKey() },
        onAction: act,
        onClosed: () => closeRef.current(),
        contextMenu: false,
        eventAt: currentInputAt(),
      });
    } else if (!next) {
      panel.close();
    }
    openRef.current = next;
    setOpen(next);
    onOpenChange?.(next);
  }, [act, onOpenChange, panel]);
  closeRef.current = () => updateOpen(false);

  const inPanel = open && panel.session !== null;
  // The picker is open in the panel: the button looks as it does with its
  // picker open on the page.
  const openLook = inPanel ? { "data-state": "open", "aria-expanded": true } : {};
  return (
    <DropdownMenu open={onPage} onOpenChange={updateOpen} modal={false}>
      <DropdownMenuTrigger asChild ref={triggerRef}>
        {children ? (
          cloneElement(children, openLook)
        ) : (
          <Button
            variant="raised"
            size="icon-xs"
            aria-label="Connect"
            className={className}
            data-element-hover-connect=""
            {...openLook}
          >
            <Plus aria-hidden="true" />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        widthRole={spec.role}
        className={menuSurfaceClass(spec.role)}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <MenuSpecView spec={spec} dispatch={act} open={onPage} />
      </DropdownMenuContent>
      {inPanel && panel.session !== null && (
        <ElementMenuPanelUpdates session={panel.session} kind="connect" element={element} tags={tags} currentTag={currentTag} copyNote={null} />
      )}
    </DropdownMenu>
  );
}
