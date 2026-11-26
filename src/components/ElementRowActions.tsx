// An element row's commands (SPEC_SEARCH_OVERLAY.md, «Команды строки»): More,
// Source and Connect in a row at the row's right end, Connect at the edge.
// They are the feed element's own controls (ElementHoverMenu.tsx), so the row does
// what the element does. A search result and a related note of the open element
// show them alike.

import { useEffect, useRef, useState, type ComponentProps } from "react";
import {
  ElementConnectMenu,
  ElementMoreMenu,
  ElementSourceButton,
} from "@/components/ElementHoverMenu";
import { isSafeUrl } from "@/lib/assets";
import { cn } from "@/lib/utils";
import type { IndexedElement, LightElement, TagCount } from "@/types";

/** An `icon-xs` button is 24 px; the element sets its buttons 4 px apart. */
const ACTION_BUTTON_PX = 24;
const ACTION_GAP_PX = 4;
/** Between the row's text and the first button: the row's own gap (`gap-2`). */
const TEXT_TO_ACTIONS_PX = 8;

/** Source is offered under the element's own check: a safe link. */
export function elementRowHasSource(element: Pick<LightElement, "url">): boolean {
  return element.url != null && isSafeUrl(element.url);
}

/** What the row's text leaves free at its end while the buttons show. */
export function elementRowActionsReservePx(element: Pick<LightElement, "url">): number {
  const buttons = elementRowHasSource(element) ? 3 : 2;
  return buttons * ACTION_BUTTON_PX + (buttons - 1) * ACTION_GAP_PX + TEXT_TO_ACTIONS_PX;
}

type CloseAutoFocus = NonNullable<ComponentProps<typeof ElementConnectMenu>["onCloseAutoFocus"]>;

interface ElementRowActionsProps<TElement extends LightElement | IndexedElement> {
  element: TElement;
  vaultPath: string;
  tags: TagCount[];
  currentTag?: string;
  /** The pointer is on the row. An open menu shows the buttons as well. */
  visible: boolean;
  /** Counts presses of the keystroke that opens or closes the More menu. */
  moreMenuRequestSequence?: number;
  /** That keystroke, named in the More button's tooltip. */
  moreMenuShortcut?: string;
  onToggleTag: (slug: string, tag: string, hasTag: boolean) => void;
  onCreateAndAssign: (tag: string, elementSlug: string) => void;
  onRequestRename: (element: TElement) => void;
  onRequestDelete: (slug: string) => void;
  /** Whether one of the row's menus is open. */
  onMenuOpenChange: (slug: string, open: boolean) => void;
  /** A closing menu sends focus here instead of to its button. */
  onMenuCloseAutoFocus: CloseAutoFocus;
}

export function ElementRowActions<TElement extends LightElement | IndexedElement>({
  element,
  vaultPath,
  tags,
  currentTag,
  visible,
  moreMenuRequestSequence = 0,
  moreMenuShortcut,
  onToggleTag,
  onCreateAndAssign,
  onRequestRename,
  onRequestDelete,
  onMenuOpenChange,
  onMenuCloseAutoFocus,
}: ElementRowActionsProps<TElement>) {
  // A press counted before these buttons mounted was meant for another row:
  // the menu answers only to the presses that come after.
  const [requestBase] = useState(moreMenuRequestSequence);
  const moreMenuRequest = Math.max(0, moreMenuRequestSequence - requestBase);
  const [moreOpen, setMoreOpen] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const menuOpen = moreOpen || connectOpen;
  const shown = visible || menuOpen;

  // The list holds the row while its menu is open. A row that goes away
  // with its menu open (deleted from that menu) lets go of it.
  const slug = element.slug;
  const reportedRef = useRef<{ slug: string; open: boolean }>({ slug, open: false });
  const onMenuOpenChangeRef = useRef(onMenuOpenChange);
  onMenuOpenChangeRef.current = onMenuOpenChange;
  useEffect(() => {
    if (reportedRef.current.open === menuOpen) return;
    reportedRef.current = { slug, open: menuOpen };
    onMenuOpenChangeRef.current(slug, menuOpen);
  }, [menuOpen, slug]);
  useEffect(() => () => {
    if (reportedRef.current.open) onMenuOpenChangeRef.current(reportedRef.current.slug, false);
  }, []);

  return (
    <div
      className={cn(
        // Over the row's right end, at the plate's inset, where the text
        // stops short of it. The element's answer to the pointer, Отклик: in
        // on the enter time, out on the shorter exit time, at once at Off
        // (SPEC_ELEMENT_STATES.md, С7.6, С8.4; SPEC_MOTION_LEVELS.md, Л7); no
        // lift, nothing moves.
        "absolute inset-y-0 right-plate flex items-center gap-1 transition-opacity ease-(--motion-ease)",
        shown
          ? "opacity-100 duration-(--motion-enter) starting:opacity-0"
          : "pointer-events-none opacity-0 duration-(--motion-exit)",
      )}
      data-element-row-actions=""
      data-visible={shown ? "true" : "false"}
      // Hidden, the buttons are out of reach of Tab and of assistive
      // technology.
      inert={!shown}
      aria-hidden={shown ? undefined : true}
    >
      <ElementMoreMenu
        element={element}
        vaultPath={vaultPath}
        tags={tags}
        currentTag={currentTag}
        onToggleTag={onToggleTag}
        onCreateAndAssign={onCreateAndAssign}
        onRequestRename={onRequestRename}
        onRequestDelete={onRequestDelete}
        openRequestSequence={moreMenuRequest}
        triggerVariant="raised"
        triggerSize="icon-xs"
        triggerShortcut={moreMenuShortcut}
        onOpenChange={setMoreOpen}
        onCloseAutoFocus={onMenuCloseAutoFocus}
      />
      {elementRowHasSource(element) && <ElementSourceButton url={element.url!} />}
      <ElementConnectMenu
        element={element}
        tags={tags}
        currentTag={currentTag}
        onToggleTag={onToggleTag}
        onCreateAndAssign={onCreateAndAssign}
        onOpenChange={setConnectOpen}
        onCloseAutoFocus={onMenuCloseAutoFocus}
      />
    </div>
  );
}
