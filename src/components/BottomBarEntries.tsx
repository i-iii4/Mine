// The bottom bar's entries (SPEC_KEYBOARD.md, «Доступность команд»;
// src/lib/barCommands.ts). An entry stands exactly while its command's key
// acts, and where the keyboard stands decides that: the bar follows every
// move of the focus. It follows it here, in its own component, and not in
// the page's: a focus that moves (into a menu that opens, into a field)
// renders the bar's entries again and nothing else of the page. While the
// page itself held the keyboard's place, each such move rendered the whole
// page, some 1800 components, in the frame the menu was to appear in
// (SPEC_MENU_WINDOW.md, МО71а). The entries the bar has no room for are read
// here as well: the page measures the bar and keeps the result in a store it
// does not read, so a new set renders the entries alone (PLAN.md, 51.128).

import { useLayoutEffect } from "react";
import { ActionButton } from "@/components/ActionButton";
import {
  offerOf,
  referenceWhile,
  useKeyboardPlace,
  useOfferedBarCommands,
  type BarOffers,
  type CommandAct,
  type KeyboardPlace,
  type OfferedEntry,
} from "@/lib/barCommands";
import { commandById } from "@/lib/commandRegistry";
import { useStoreValue, type ValueStore } from "@/lib/valueStore";

export interface BottomBarEntriesProps {
  /** The page's own commands, given where the keyboard stands: the same
   *  functions the keys' handlers run. */
  newCollectionAction: (at: KeyboardPlace) => CommandAct | null;
  switchCollectionAvailable: (at: KeyboardPlace) => boolean;
  elementMenuAction: (at: KeyboardPlace) => CommandAct | null;
  /** The entries of a sidebar row holding the keyboard (SPEC_KEYBOARD.md, М6). */
  sidebarOffers: BarOffers;
  sidebarShown: boolean;
  sidebarNarrow: boolean;
  hasSelection: boolean;
  /** The entries the narrow bar hides by priority (src/lib/bottomBarOverflow.ts). */
  hiddenBarEntries: ValueStore<ReadonlySet<string>>;
  onToggleSidebar: () => void;
  onFindElements: () => void;
  onOpenSettings: () => void;
  /** Called after each drawing of the entries: their set changed, and the
   *  bar is measured again. */
  onEntriesDrawn: () => void;
}

export function BottomBarEntries({
  newCollectionAction,
  switchCollectionAvailable,
  elementMenuAction,
  sidebarOffers,
  sidebarShown,
  sidebarNarrow,
  hasSelection,
  hiddenBarEntries: hiddenBarEntriesStore,
  onToggleSidebar,
  onFindElements,
  onOpenSettings,
  onEntriesDrawn,
}: BottomBarEntriesProps) {
  const hiddenBarEntries = useStoreValue(hiddenBarEntriesStore);
  // The entries the feed, the open element and its panel offer, and where the
  // keyboard stands for the page's own.
  const offeredBarCommands = useOfferedBarCommands();
  const keyboardPlace = useKeyboardPlace();
  // The set of entries changes with the focus as well as with the page's
  // state: the bar is measured again after every drawing; the page's setter
  // ignores a result that did not change.
  useLayoutEffect(() => {
    onEntriesDrawn();
  });

  const pageBarOffers: BarOffers = {
    "new-collection": offerOf(newCollectionAction(keyboardPlace)),
    "switch-collection": referenceWhile(switchCollectionAvailable(keyboardPlace)),
    "element-menu": offerOf(elementMenuAction(keyboardPlace), { command: "element-menu-open" }),
    ...sidebarOffers,
  };
  const barOffer = (id: string): Pick<OfferedEntry, "command" | "name" | "pressable" | "run"> | null => {
    const own = pageBarOffers[id];
    if (own) {
      const act = own.run;
      return {
        command: own.command ?? id,
        name: own.name ?? null,
        pressable: act !== undefined,
        run: (source) => act?.(source),
      };
    }
    return offeredBarCommands.get(id) ?? null;
  };
  // One entry of the bar: its name and chord from the registry, unless its state
  // names it; pressable when its command has an act, a reference otherwise.
  const barEntry = (id: string) => {
    const offer = barOffer(id);
    if (offer === null) return null;
    const command = commandById(offer.command);
    return (
      <span
        key={id}
        data-bar-entry={id}
        className="inline-flex shrink-0 items-center"
        style={hiddenBarEntries.has(id) ? { display: "none" } : undefined}
      >
        <ActionButton
          chrome
          hotkey={command.combo}
          readOnly={!offer.pressable}
          onClick={offer.pressable ? () => offer.run("pointer") : undefined}
        >
          {offer.name ?? command.name}
        </ActionButton>
      </span>
    );
  };

  return (
    <>
      {/* Same command as the View menu item and the two-finger swipe. It
          leads because it changes the shape of the window itself. */}
      <span
        data-bar-entry="toggle-sidebar"
        className="inline-flex shrink-0 items-center"
        style={hiddenBarEntries.has("toggle-sidebar") ? { display: "none" } : undefined}
      >
        <ActionButton chrome hotkey={commandById("toggle-sidebar").combo} onClick={() => onToggleSidebar()}>
          {sidebarShown ? "Hide Sidebar" : "Show Sidebar"}
        </ActionButton>
      </span>
      {/* The new collection is named in the sidebar list: with the sidebar
          hidden there is nowhere to name it, so the entry leaves the bar
          though ⇧⌘N still makes an untitled one. */}
      {sidebarShown && barEntry("new-collection")}
      {/* Contextual entries only append at the end of the group: what the
          user has already seen never shifts. During a selection the bar
          narrows to the selection's own commands: the walk's reference
          leaves though the arrows still move the focus, Focus leaves because
          ↵ selects, esc arrives. */}
      {barEntry("switch-collection")}
      {!hasSelection && barEntry("navigate")}
      {barEntry("open-focused")}
      {/* Pressable: the menu opens where the focus is — in the feed at
          its element, over an open element in its top menu. The chord shown
          is the one that opens this menu here: each surface's command
          has its own binding (Ф11). */}
      {barEntry("element-menu")}
      {barEntry("close-element")}
      {barEntry("clear-selection")}
      {/* The way into the open element's panel, under the text or beside it,
          and a button's or a row's commands while one holds the keyboard; the
          element's Command and Close have left (SPEC_KEYBOARD.md, СК9). */}
      {barEntry("element-to-related-below")}
      {barEntry("element-to-related-beside")}
      {barEntry("related-buttons-navigate")}
      {barEntry("related-navigate")}
      {barEntry("related-open")}
      {barEntry("related-to-list")}
      {barEntry("related-menu")}
      {barEntry("related-back")}
      {/* The keyboard's focus on a sidebar row (SPEC_KEYBOARD.md, М6): the element's
          commands have left with the element's focus. */}
      {barEntry("sidebar-navigate")}
      {barEntry("sidebar-open")}
      {barEntry("sidebar-menu")}
      {barEntry("sidebar-go")}
      {barEntry("sidebar-unfocus")}
      {!sidebarNarrow && <div className="flex-1" data-bar-spacer="" />}
      <span
        data-bar-entry="find-elements"
        className="inline-flex shrink-0 items-center"
        style={hiddenBarEntries.has("find-elements") ? { display: "none" } : undefined}
      >
        <ActionButton
          chrome
          hotkey={commandById("find-elements").combo}
          onClick={onFindElements}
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
        <ActionButton chrome hotkey={commandById("settings").combo} onClick={() => onOpenSettings()}>
          {commandById("settings").name}
        </ActionButton>
      </span>
    </>
  );
}
