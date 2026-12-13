import * as React from "react"
import { AlertDialog as AlertDialogPrimitive } from "radix-ui"

import { useMotionKeyRef } from "@/lib/motionInput"
import { isMenuDismissPress } from "@/lib/openMenus"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import {
  MODAL_DESCRIPTION_CLASS,
  MODAL_FOOTER_CLASS,
  MODAL_HEADER_CLASS,
  MODAL_OVERLAY_CLASS,
  MODAL_SURFACE_CLASS,
  MODAL_TITLE_CLASS,
  MODAL_WIDTH_CLASS,
  type ModalWidth,
} from "@/components/ui/modal-window"

// A window that asks (DESIGN_SYSTEM.md, «Окна»): the same anatomy as Dialog,
// without the close button, since Cancel is its way out. A question by
// width, unless it shows what the action touches (a list, a preview).

// A press on the scrim is the window's Cancel (user's decision of
// 13.12.2026): the scrim presses the window's own Cancel button, so a Cancel
// that is unavailable while the action runs keeps the window open.
const AlertDialogCancelRefContext =
  React.createContext<React.RefObject<HTMLButtonElement | null> | null>(null)

function AlertDialog({
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Root>) {
  return <AlertDialogPrimitive.Root data-slot="alert-dialog" {...props} />
}

function AlertDialogTrigger({
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Trigger>) {
  return (
    <AlertDialogPrimitive.Trigger data-slot="alert-dialog-trigger" {...props} />
  )
}

function AlertDialogPortal({
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Portal>) {
  return (
    <AlertDialogPrimitive.Portal data-slot="alert-dialog-portal" {...props} />
  )
}

// As Dialog's: a window a key opened and its scrim land at once, and so does
// their closing by a key (SPEC_MOTION_LEVELS.md, М5, УД4).
function AlertDialogOverlay({
  className,
  ref,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Overlay>) {
  const keyRef = useMotionKeyRef(ref)
  return (
    <AlertDialogPrimitive.Overlay
      ref={keyRef}
      data-slot="alert-dialog-overlay"
      className={cn(MODAL_OVERLAY_CLASS, className)}
      {...props}
    />
  )
}

function AlertDialogContent({
  className,
  children,
  widthRole = "question",
  ref,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Content> & {
  widthRole?: ModalWidth
}) {
  const keyRef = useMotionKeyRef(ref)
  const cancelRef = React.useRef<HTMLButtonElement | null>(null)
  return (
    <AlertDialogPortal>
      <AlertDialogOverlay
        onPointerDown={(event) => {
          // The main button alone, as a press outside a Dialog; a press
          // outside a menu open over the window closes the menu only.
          if (event.button !== 0 || event.ctrlKey) return
          if (isMenuDismissPress(event.nativeEvent)) return
          cancelRef.current?.click()
        }}
      />
      <AlertDialogPrimitive.Content
        ref={keyRef}
        data-slot="alert-dialog-content"
        data-modal-width={widthRole}
        className={cn(MODAL_SURFACE_CLASS, MODAL_WIDTH_CLASS[widthRole], className)}
        {...props}
      >
        <AlertDialogCancelRefContext.Provider value={cancelRef}>
          {children}
        </AlertDialogCancelRefContext.Provider>
      </AlertDialogPrimitive.Content>
    </AlertDialogPortal>
  )
}

function AlertDialogHeader({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-header"
      className={cn(MODAL_HEADER_CLASS, className)}
      {...props}
    />
  )
}

function AlertDialogFooter({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-footer"
      className={cn(MODAL_FOOTER_CLASS, className)}
      {...props}
    />
  )
}

function AlertDialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Title>) {
  return (
    <AlertDialogPrimitive.Title
      data-slot="alert-dialog-title"
      className={cn(MODAL_TITLE_CLASS, className)}
      {...props}
    />
  )
}

function AlertDialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Description>) {
  return (
    <AlertDialogPrimitive.Description
      data-slot="alert-dialog-description"
      className={cn(MODAL_DESCRIPTION_CLASS, className)}
      {...props}
    />
  )
}

function AlertDialogAction({
  className,
  variant = "default",
  size = "default",
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Action> &
  Pick<React.ComponentProps<typeof Button>, "variant" | "size">) {
  // The class goes to Button, which merges it with the variant's: on the
  // slotted child it would only be appended, and `text-detach` would lose
  // to the base `text-foreground` again.
  return (
    <Button variant={variant} size={size} className={className} asChild>
      <AlertDialogPrimitive.Action
        data-slot="alert-dialog-action"
        {...props}
      />
    </Button>
  )
}

// A text action always has a body (DESIGN_SYSTEM.md, «Закон текстовой
// кнопки»): Cancel is `secondary`, framed, never a bare `ghost` label.
function AlertDialogCancel({
  className,
  variant = "secondary",
  size = "default",
  ref,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Cancel> &
  Pick<React.ComponentProps<typeof Button>, "variant" | "size">) {
  const cancelRef = React.useContext(AlertDialogCancelRefContext)
  // The scrim's press finds the button here (`AlertDialogCancelRefContext`).
  const setRef = React.useCallback(
    (node: HTMLButtonElement | null) => {
      if (cancelRef) cancelRef.current = node
      if (typeof ref === "function") ref(node)
      else if (ref) ref.current = node
    },
    [cancelRef, ref],
  )
  return (
    <Button variant={variant} size={size} className={className} asChild>
      <AlertDialogPrimitive.Cancel
        ref={setRef}
        data-slot="alert-dialog-cancel"
        {...props}
      />
    </Button>
  )
}

export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
  AlertDialogTrigger,
}
