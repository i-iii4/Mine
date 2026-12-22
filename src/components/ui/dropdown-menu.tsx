"use client"

import * as React from "react"
import { CheckIcon, ChevronRightIcon } from "lucide-react"
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui"

import { MenuIconSlot } from "@/components/ui/menu-icon-slot"
import {
  FLOATING_LAYER_EDGE_PX,
  MENU_PLATE_GAP_PX,
  MENU_POINT_OFFSET_PX,
  menuPlateOf,
  menuPlateOffsets,
  plateMenuAlign,
  type FloatingMenuWidth,
  type MenuAlign,
  type MenuAnchor,
  type MenuPlateOffsets,
  type MenuSide,
} from "@/lib/floatingLayer"
import { useMotionKeyRef } from "@/lib/motionInput"
import { menuTriggerOf, useMenuSurface } from "@/lib/openMenus"
import { MenuBlinkScopeContext, createMenuBlinkScope, setMenuBlinkScopeOpen, useMenuItemBlink } from "@/lib/menuBlink"
import { cn } from "@/lib/utils"


const DropdownMenuPortalContainerContext = React.createContext<HTMLElement | null>(null)

function DropdownMenuPortalContainerProvider({
  container,
  children,
}: {
  container: HTMLElement | null
  children: React.ReactNode
}) {
  return (
    <DropdownMenuPortalContainerContext.Provider value={container}>
      {children}
    </DropdownMenuPortalContainerContext.Provider>
  )
}

// Never modal: a modal menu turns the pointer off for everything under it, and
// the hover with it. src/lib/openMenus.ts keeps the rest of what modal did.
//
// The root keeps what its items share of a choice (src/lib/menuBlink.ts): one
// item blinks at a time, and a menu that is closing takes no choice. A
// controlled menu is closing from the moment its owner sets `open` false;
// an uncontrolled one from Radix's word that it closes.
function DropdownMenu({
  open,
  defaultOpen,
  onOpenChange,
  ...props
}: Omit<React.ComponentProps<typeof DropdownMenuPrimitive.Root>, "modal"> & {
  modal?: false
}) {
  const [scope] = React.useState(() => createMenuBlinkScope(open ?? defaultOpen ?? false))
  // Before the items' effects and timers can read it.
  React.useLayoutEffect(() => {
    if (open !== undefined) setMenuBlinkScopeOpen(scope, open)
  }, [open, scope])
  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      if (open === undefined) setMenuBlinkScopeOpen(scope, next)
      onOpenChange?.(next)
    },
    [open, onOpenChange, scope]
  )
  return (
    <MenuBlinkScopeContext.Provider value={scope}>
      <DropdownMenuPrimitive.Root
        data-slot="dropdown-menu"
        open={open}
        defaultOpen={defaultOpen}
        onOpenChange={handleOpenChange}
        {...props}
        modal={false}
      />
    </MenuBlinkScopeContext.Provider>
  )
}

function DropdownMenuPortal({
  container,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Portal>) {
  const contextContainer = React.useContext(DropdownMenuPortalContainerContext)
  return (
    <DropdownMenuPrimitive.Portal
      data-slot="dropdown-menu-portal"
      container={container ?? contextContainer ?? undefined}
      {...props}
    />
  )
}

function shouldIgnoreModifiedTriggerKey(event: React.KeyboardEvent): boolean {
  if (!event.metaKey && !event.altKey && !event.ctrlKey) return false
  return (
    event.key === "ArrowDown" ||
    event.key === "ArrowUp" ||
    event.key === "Enter" ||
    event.key === " "
  )
}

function DropdownMenuTrigger({
  onKeyDownCapture,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>) {
  const handleKeyDownCapture = React.useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>) => {
      onKeyDownCapture?.(event)
      if (event.defaultPrevented) return
      if (!shouldIgnoreModifiedTriggerKey(event)) return

      event.preventDefault()
      event.stopPropagation()
    },
    [onKeyDownCapture]
  )

  return (
    <DropdownMenuPrimitive.Trigger
      data-slot="dropdown-menu-trigger"
      onKeyDownCapture={handleKeyDownCapture}
      {...props}
    />
  )
}

// Every dropdown menu opens MENU_PLATE_GAP_PX off the visible plate of its
// button (user's decision of 11.10.2026; DESIGN_SYSTEM.md, «Всплывающие
// элементы», «Отступ от кнопки») and right and down off it: its left edge on
// the plate's left, turned onto the plate's right edge where the window's
// right edge leaves no room (user's decision of 16.11.2026;
// SPEC_MENU_WINDOW.md, МО7, МО69). Radix anchors to the trigger's box, and a
// chrome button's box is the whole row with its plate centred inside, so the
// edge and both offsets are measured from the plate on every opening. A menu
// that flips to the other side keeps the gap: the plate stands as far from
// the box's top as from its bottom.
function useMenuPlateOffsets(
  surface: HTMLElement | null,
  side: MenuSide,
  fixedAlign: MenuAlign | undefined,
  edge: number,
  plateOf?: (trigger: HTMLElement) => HTMLElement | null
): MenuPlateOffsets & { align: MenuAlign } {
  const [offsets, setOffsets] = React.useState<MenuPlateOffsets & { align: MenuAlign }>({
    sideOffset: MENU_PLATE_GAP_PX,
    alignOffset: 0,
    align: fixedAlign ?? "start",
  })
  React.useLayoutEffect(() => {
    if (!surface) return
    const trigger = menuTriggerOf(surface)
    if (!trigger) return
    const plate = (plateOf?.(trigger) ?? menuPlateOf(trigger)).getBoundingClientRect()
    // The surface's width is its role's (global.css), known before Radix
    // places it.
    const align =
      fixedAlign ?? plateMenuAlign(plate, surface.offsetWidth, { left: edge, right: window.innerWidth - edge })
    const next = { ...menuPlateOffsets(trigger.getBoundingClientRect(), plate, side, align), align }
    setOffsets((current) =>
      current.sideOffset === next.sideOffset && current.alignOffset === next.alignOffset && current.align === next.align
        ? current
        : next
    )
  }, [surface, side, fixedAlign, edge, plateOf])
  return offsets
}

/** The distance a layer keeps from the window's left and right edges. */
function sideEdgeOf(padding: React.ComponentProps<typeof DropdownMenuPrimitive.Content>["collisionPadding"]): number {
  if (typeof padding === "number") return padding
  return Math.max(padding?.left ?? 0, padding?.right ?? 0)
}

const SUB_CONTENT = '[data-slot="dropdown-menu-sub-content"]'

// Whether the focus stands in a submenu of this menu, at any depth. A
// submenu stands in the portal beside its menu (DropdownMenuSubContent), so
// the DOM no longer says it: a submenu names its row (`aria-labelledby`), and
// the row stands in the menu above it. A menu that opens with its submenu
// holding the focus leaves the focus there, as it did while the submenu
// stood inside it: Radix's focus scope asks the DOM.
function focusInOwnSubmenu(content: HTMLElement): boolean {
  const root = content.getRootNode()
  if (!(root instanceof Document || root instanceof ShadowRoot)) return false
  let submenu = root.activeElement?.closest(SUB_CONTENT) ?? null
  while (submenu) {
    const rowId = submenu.getAttribute("aria-labelledby")
    const row = rowId ? root.getElementById(rowId) : null
    if (!row) return false
    if (content.contains(row)) return true
    submenu = row.closest(SUB_CONTENT)
  }
  return false
}

// Radix's root content hands its props on to its focus scope, whose mount
// handler is `onOpenAutoFocus`; the public type leaves it out
// (@radix-ui/react-menu, MenuContentImplPrivateProps), so it goes in by a
// spread. CollectionPicker.test.tsx, «Escape in the picker inside a menu»,
// fails if Radix stops handing it on.
const keepFocusInOwnSubmenu = {
  onOpenAutoFocus: (event: Event) => {
    if (event.currentTarget instanceof HTMLElement && focusInOwnSubmenu(event.currentTarget)) {
      event.preventDefault()
    }
  },
}

// The width is the role's: `action` unless the menu is a list under a search
// field (src/lib/floatingLayer.ts). A call site never sets it in pixels, nor
// the menu's distance from its button, nor the edge of the button it stands
// on: one rule gives the edge (`plateMenuAlign`). `align` fixes the edge for
// a menu whose place was chosen elsewhere.
//
// The menu panel's page draws the menu where the backend laid it out by the
// same rules on the screen (`anchor="placed"`, SPEC_MENU_WINDOW.md, МО7): its
// trigger is a point of no size `MENU_PLATE_GAP_PX` off the menu's edge, so
// the gap and the edge are given and nothing is measured off a plate.
//
// A menu a right click opened stands at the point of the click, not off a
// button (`anchor="point"`, the trigger a box of no size on the point): its
// corner on the point with no offset, turned to the point's left where the
// right has no room and moved up off the page's bottom
// (SPEC_MENU_WINDOW.md, МО10 to МО12, МО69).
function DropdownMenuContent({
  className,
  side = "bottom",
  align,
  anchor = "plate",
  collisionPadding = FLOATING_LAYER_EDGE_PX,
  widthRole = "action",
  plateOf,
  ref,
  onPointerDownOutside,
  onCloseAutoFocus,
  ...props
}: Omit<
  React.ComponentProps<typeof DropdownMenuPrimitive.Content>,
  "side" | "align" | "sideOffset" | "alignOffset"
> & {
  side?: MenuSide
  /** The edge chosen elsewhere; by default the rule of `plateMenuAlign`. */
  align?: MenuAlign
  /** What the menu stands at: its button's plate, the point of a click, or
   *  the place the backend laid out (the menu panel's page). */
  anchor?: MenuAnchor
  widthRole?: FloatingMenuWidth
  /** The plate the menu comes out of, when it is not the trigger's own: a
   *  stable function; `null` from it falls back to the trigger. */
  plateOf?: (trigger: HTMLElement) => HTMLElement | null
}) {
  const [surfaceNode, setSurfaceNode] = React.useState<HTMLDivElement | null>(null)
  // A menu a key opened lands at once, and so does its closing by a key
  // (SPEC_MOTION_LEVELS.md, М1, УД4).
  const keyRef = useMotionKeyRef(ref)
  const ownRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      setSurfaceNode(node)
      keyRef(node)
    },
    [keyRef]
  )
  const surface = useMenuSurface("dropdown", ownRef, { onPointerDownOutside, onCloseAutoFocus })
  const placed = anchor === "placed"
  const plate = useMenuPlateOffsets(placed ? null : surfaceNode, side, align, sideEdgeOf(collisionPadding), plateOf)
  const atPoint = anchor === "point"
  return (
    <DropdownMenuPortal>
      <DropdownMenuPrimitive.Content
        ref={surface.ref}
        data-slot="dropdown-menu-content"
        data-floating-menu={widthRole}
        side={atPoint ? "right" : side}
        align={atPoint ? "start" : placed ? (align ?? "start") : plate.align}
        sideOffset={atPoint ? MENU_POINT_OFFSET_PX : placed ? MENU_PLATE_GAP_PX : plate.sideOffset}
        alignOffset={atPoint || placed ? 0 : plate.alignOffset}
        collisionPadding={collisionPadding}
        onPointerDownOutside={surface.onPointerDownOutside}
        onCloseAutoFocus={surface.onCloseAutoFocus}
        {...keepFocusInOwnSubmenu}
        className={cn(
          "bg-card text-card-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:duration-(--motion-enter) data-[state=closed]:duration-(--motion-enter) ease-(--motion-surface-ease) data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 max-h-(--radix-dropdown-menu-content-available-height) origin-(--radix-dropdown-menu-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-1 border p-surface shadow-md",
          className
        )}
        {...props}
      />
    </DropdownMenuPortal>
  )
}

function DropdownMenuGroup({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Group>) {
  return (
    <DropdownMenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />
  )
}

// A chosen item blinks once before its menu closes and its command runs
// (src/lib/menuBlink.ts; user's decisions of 13.11.2026, 20.11.2026 and
// 21.11.2026). Every item does, one whose select keeps the menu open too: the
// menu then stays after the blink. A check, a choice of a value and a
// submenu's trigger are other components and never blink.
function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  onSelect,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & {
  inset?: boolean
  variant?: "default" | "destructive" | "detach"
}) {
  const blink = useMenuItemBlink(onSelect)
  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      // global.css puts the highlight out while it is on (menuBlink.ts).
      data-menu-blink={blink.off ? "" : undefined}
      onSelect={blink.onSelect}
      className={cn(
        "focus:state-active focus:text-foreground data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:text-destructive data-[variant=destructive]:[&_svg]:!text-destructive data-[variant=detach]:text-detach data-[variant=detach]:focus:text-detach data-[variant=detach]:[&_svg]:!text-detach [&_svg:not([class*='text-'])]:text-muted-foreground focus:[&_svg:not([class*='text-'])]:text-foreground relative flex cursor-default items-center gap-2 min-h-row rounded-1 px-plate text-base outline-hidden select-none data-[disabled]:pointer-events-none data-[disabled]:text-tertiary-foreground data-[disabled]:[&_svg:not([class*='text-'])]:text-tertiary-foreground data-[inset]:pl-8 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-[13px]",
        className
      )}
      {...props}
    />
  )
}

// Same row as DropdownMenuRadioItem: an item that is on carries a check in
// the leading icon slot, and the text column stays where every other menu
// row puts it (DESIGN_SYSTEM.md, «DropdownMenu»).
function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem>) {
  return (
    <DropdownMenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      className={cn(
        "focus:state-active focus:text-foreground relative flex cursor-default items-center gap-2 min-h-row rounded-1 px-plate text-base outline-hidden select-none data-[disabled]:pointer-events-none data-[disabled]:text-tertiary-foreground data-[disabled]:[&_svg:not([class*='text-'])]:text-tertiary-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0",
        className
      )}
      checked={checked}
      {...props}
    >
      <MenuIconSlot>
        <DropdownMenuPrimitive.ItemIndicator className="flex">
          <CheckIcon className="size-[13px]" />
        </DropdownMenuPrimitive.ItemIndicator>
      </MenuIconSlot>
      {children}
    </DropdownMenuPrimitive.CheckboxItem>
  )
}

function DropdownMenuRadioGroup({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>) {
  return (
    <DropdownMenuPrimitive.RadioGroup
      data-slot="dropdown-menu-radio-group"
      {...props}
    />
  )
}

// The chosen item carries a check in the ordinary leading icon slot, the
// macOS menu convention: the text column stays where every other menu row
// puts it (DESIGN_SYSTEM.md, «Пункты (Item)»).
function DropdownMenuRadioItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem>) {
  return (
    <DropdownMenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      className={cn(
        "focus:state-active focus:text-foreground relative flex cursor-default items-center gap-2 min-h-row rounded-1 px-plate text-base outline-hidden select-none data-[disabled]:pointer-events-none data-[disabled]:text-tertiary-foreground data-[disabled]:[&_svg:not([class*='text-'])]:text-tertiary-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0",
        className
      )}
      {...props}
    >
      <MenuIconSlot>
        <DropdownMenuPrimitive.ItemIndicator className="flex">
          <CheckIcon className="size-[13px]" />
        </DropdownMenuPrimitive.ItemIndicator>
      </MenuIconSlot>
      {children}
    </DropdownMenuPrimitive.RadioItem>
  )
}

function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label> & {
  inset?: boolean
}) {
  return (
    <DropdownMenuPrimitive.Label
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn(
        "flex min-h-row items-center px-plate text-base font-semibold data-[inset]:pl-8",
        className
      )}
      {...props}
    />
  )
}

function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  return (
    <DropdownMenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn("bg-menu-line -mx-surface my-surface h-px", className)}
      {...props}
    />
  )
}

function DropdownMenuShortcut({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(
        "text-muted-foreground ml-auto text-sm tracking-widest",
        className
      )}
      {...props}
    />
  )
}

function DropdownMenuSub({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Sub>) {
  return <DropdownMenuPrimitive.Sub data-slot="dropdown-menu-sub" {...props} />
}

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubTrigger> & {
  inset?: boolean
}) {
  return (
    <DropdownMenuPrimitive.SubTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      className={cn(
        "focus:state-active focus:text-foreground data-[state=open]:state-active data-[state=open]:text-foreground [&_svg:not([class*='text-'])]:text-muted-foreground focus:[&_svg:not([class*='text-'])]:text-foreground data-[state=open]:[&_svg:not([class*='text-'])]:text-foreground flex cursor-default items-center gap-2 min-h-row rounded-1 px-plate text-base outline-hidden select-none data-[inset]:pl-8 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-[13px]",
        className
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ml-auto size-[13px]" />
    </DropdownMenuPrimitive.SubTrigger>
  )
}

// A submenu the arrow opened lands at once (SPEC_MOTION_LEVELS.md, М1); one
// inside a menu a key opened does with its menu.
//
// A submenu stands in the portal beside its menu, not inside it: in the
// glass look a menu blurs what lies under it, and an element that blurs its
// backdrop is the backdrop's root for what stands inside it, so a submenu
// inside its menu would find nothing to blur beyond the menu's box and show
// the page through it sharp (SPEC_GLASS_MENUS.md, ГМ4). React keeps the
// submenu inside its menu for context and events.
function DropdownMenuSubContent({
  className,
  collisionPadding = FLOATING_LAYER_EDGE_PX,
  widthRole = "action",
  ref,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent> & {
  widthRole?: FloatingMenuWidth
}) {
  const keyRef = useMotionKeyRef(ref)
  return (
    <DropdownMenuPortal>
      <DropdownMenuPrimitive.SubContent
        ref={keyRef}
        data-slot="dropdown-menu-sub-content"
        data-floating-menu={widthRole}
        collisionPadding={collisionPadding}
        className={cn(
          "bg-card text-card-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:duration-(--motion-enter) data-[state=closed]:duration-(--motion-enter) ease-(--motion-surface-ease) data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 origin-(--radix-dropdown-menu-content-transform-origin) overflow-hidden rounded-1 border p-surface shadow-md",
          className
        )}
        {...props}
      />
    </DropdownMenuPortal>
  )
}

export {
  DropdownMenu,
  DropdownMenuPortal,
  DropdownMenuPortalContainerProvider,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
}
