import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { lastInputIsKey, MOTION_KEY_ATTRIBUTE } from "@/lib/motionInput"
import { cn } from "@/lib/utils"
import { Tabs as TabsPrimitive } from "radix-ui"

// shadcn/ui Tabs (registry, 03.10.2026) with one variant of Mine's own:
// `chrome`, the pill every segmented switch of the app is (DESIGN_SYSTEM.md,
// «Пилюля»). `default` and `line` stay as the registry drew them.

// Focus alone never chooses (`activationMode="manual"` by default): a press,
// Enter or Space does, and the arrows move the focus between segments. Focus
// coming back to a segment, a menu closing or a window giving the keyboard
// back, switched the view and the theme (SPEC_DEEP_AUDIT.md, Е6.11).
function Tabs({
  className,
  orientation = "horizontal",
  activationMode = "manual",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation={orientation}
      orientation={orientation}
      activationMode={activationMode}
      className={cn(
        "group/tabs flex gap-2 data-[orientation=horizontal]:flex-col",
        className
      )}
      {...props}
    />
  )
}

type TabsListVariant = "default" | "line" | "chrome"
/** The pill's size: `row` stands in a chrome row (a 24px pill on the row's
 *  height), `setting` in a row of the settings window (the same 24px in the
 *  window's own text), `panel` in the clipper (a 32px pill). */
type TabsListSize = "row" | "setting" | "panel"

/** The list's variant, for its triggers. */
const TabsListVariantContext = React.createContext<TabsListVariant>("default")

const tabsListVariants = cva(
  "group/tabs-list inline-flex w-fit items-center justify-center rounded-lg p-[3px] text-muted-foreground group-data-[orientation=horizontal]/tabs:h-9 group-data-[orientation=vertical]/tabs:h-fit group-data-[orientation=vertical]/tabs:flex-col data-[variant=line]:rounded-none",
  {
    variants: {
      variant: {
        default: "bg-muted",
        line: "gap-1 bg-transparent",
        // The pill: a track and the chosen segment's button seated flush in
        // it (user's decision of 07.10.2026, DESIGN_SYSTEM.md, «Пилюля»).
        // The track is the hover plate's own state layer; the button steps
        // from the surface under the pill, a quarter s brighter than the
        // track, not from the track, so nothing stacks twice. The list
        // passes no surface on.
        chrome: "relative shrink-0 rounded-1 bg-transparent p-0",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

const pillSizeClasses: Record<TabsListSize, string> = {
  row: "chrome-control [--tabs-pill-height:var(--chrome-control-plate-height)] font-mono text-sm group-data-[orientation=horizontal]/tabs:h-[var(--chrome-row-content-height)]",
  setting: "[--tabs-pill-height:var(--chrome-control-plate-height)] text-base group-data-[orientation=horizontal]/tabs:h-[var(--tabs-pill-height)]",
  panel: "[--tabs-pill-height:32px] text-base group-data-[orientation=horizontal]/tabs:h-[var(--tabs-pill-height)]",
}

/**
 * The chosen segment's button follows the chosen trigger: placed at once on
 * the first frame and when the pill's width changes, slid there when the
 * choice changes. The choice is read from the triggers' `data-state`, so a
 * controlled and an uncontrolled `Tabs` move it alike.
 *
 * The button is placed on the element itself, in the same task as the
 * triggers' `data-state` flips, not through a React state: a render later
 * would start the slide frames after the labels began their colour change.
 * A second choice during a slide retargets the CSS transition from where
 * the button is, so it never jumps.
 */
function useChosenSegment(list: HTMLElement | null, indicator: HTMLElement | null): void {
  React.useLayoutEffect(() => {
    if (!list || !indicator) return
    const place = (animate: boolean) => {
      const chosen = list.querySelector<HTMLElement>(
        ':scope > [data-slot="tabs-trigger"][data-state="active"]'
      )
      indicator.hidden = !chosen
      if (!chosen) return
      // Rects, not offsetLeft and offsetWidth: those round to whole pixels,
      // and a label's width is fractional, so a rounded button stops short
      // of the track's far edge.
      const segment = chosen.getBoundingClientRect()
      const x = segment.left - list.getBoundingClientRect().left
      // A choice by a key, on the pill or elsewhere, slides nowhere: the
      // button stands on the new segment at once (SPEC_MOTION_LEVELS.md, М7).
      indicator.toggleAttribute(
        "data-animate",
        animate && !list.hasAttribute(MOTION_KEY_ATTRIBUTE) && !lastInputIsKey()
      )
      indicator.style.width = `${segment.width}px`
      indicator.style.transform = `translateX(${x}px)`
    }
    place(false)
    const choice = new MutationObserver(() => place(true))
    choice.observe(list, { subtree: true, attributes: true, attributeFilter: ["data-state"] })
    const size = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => place(false))
    size?.observe(list)
    return () => {
      choice.disconnect()
      size?.disconnect()
    }
  }, [list, indicator])
}

/**
 * A key on the pill marks it `data-motion-key` until the pointer presses or
 * moves on it: a choice by a key lands at once at every level, the button and
 * the labels' colour alike (SPEC_MOTION_LEVELS.md, М7, УД4). Set as the key
 * goes down, before the choice it makes, so the colour change starts at
 * once; the pointer's next move clears it before its hover answers.
 */
function useKeyChoice(list: HTMLElement | null): void {
  React.useEffect(() => {
    if (!list) return
    const markKey = () => {
      if (lastInputIsKey()) list.setAttribute(MOTION_KEY_ATTRIBUTE, "")
    }
    const clearKey = () => {
      if (!lastInputIsKey()) list.removeAttribute(MOTION_KEY_ATTRIBUTE)
    }
    list.addEventListener("keydown", markKey, true)
    list.addEventListener("pointerdown", clearKey, true)
    list.addEventListener("pointermove", clearKey, true)
    return () => {
      list.removeEventListener("keydown", markKey, true)
      list.removeEventListener("pointerdown", clearKey, true)
      list.removeEventListener("pointermove", clearKey, true)
      list.removeAttribute(MOTION_KEY_ATTRIBUTE)
    }
  }, [list])
}

function TabsList({
  className,
  variant = "default",
  size = "row",
  children,
  ref,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> &
  VariantProps<typeof tabsListVariants> & {
    /** chrome: the pill's size. */
    size?: TabsListSize
  }) {
  const resolved = variant ?? "default"
  const [list, setList] = React.useState<HTMLDivElement | null>(null)
  const setRefs = React.useCallback(
    (node: HTMLDivElement | null) => {
      setList(node)
      if (typeof ref === "function") ref(node)
      else if (ref) ref.current = node
    },
    [ref]
  )
  const [indicator, setIndicator] = React.useState<HTMLSpanElement | null>(null)
  useChosenSegment(resolved === "chrome" ? list : null, indicator)
  useKeyChoice(resolved === "chrome" ? list : null)
  return (
    <TabsListVariantContext.Provider value={resolved}>
      <TabsPrimitive.List
        ref={setRefs}
        data-slot="tabs-list"
        data-variant={resolved}
        data-size={resolved === "chrome" ? size : undefined}
        className={cn(
          tabsListVariants({ variant: resolved }),
          resolved === "chrome" && pillSizeClasses[size],
          className,
        )}
        {...props}
      >
        {resolved === "chrome" && (
          <>
            <span
              aria-hidden="true"
              data-tabs-track=""
              className="pointer-events-none absolute inset-x-0 h-[var(--tabs-pill-height)] rounded-1 state-active"
            />
            {/* The chosen segment's button: flush with the track, as tall
                as the pill, over its own share of it. A button with depth
                whose face is the pill's own step (from the surface under
                the pill, 1¼ s in light and 1¾ s in dark, no state layer),
                so the button style's edges follow that face. It slides to
                a new choice calmly, as Перемещение: on the move curve, the
                sine ease-in-out, no fling at the start, no hard stop, so
                its two edges travel together and the button does not
                stretch and spring back; 200ms in Full, 150ms in Minimal, at
                Off and from a key at once (SPEC_MOTION_LEVELS.md, М7, РД1).
                Its place and width are set by useChosenSegment, not here. */}
            <span
              ref={setIndicator}
              aria-hidden="true"
              data-tabs-indicator=""
              className={cn(
                "pointer-events-none absolute left-0 h-[var(--tabs-pill-height)] rounded-1 bg-component-fill-inner",
                "[--button-face-step:var(--pill-chosen-elevation)] [--button-face-layer:none] [--button-face-share:0%]",
                "motion-safe:data-[animate]:transition-[transform,width] motion-safe:data-[animate]:duration-(--motion-move) motion-safe:data-[animate]:ease-(--motion-move-ease)",
              )}
            />
          </>
        )}
        {children}
      </TabsPrimitive.List>
    </TabsListVariantContext.Provider>
  )
}

const registryTriggerClasses = cn(
  "relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-2 py-1 text-sm font-normal whitespace-nowrap text-foreground/60 transition-all duration-(--motion-enter) ease-(--motion-ease) group-data-[orientation=vertical]/tabs:w-full group-data-[orientation=vertical]/tabs:justify-start hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 group-data-[variant=default]/tabs-list:data-[state=active]:shadow-sm group-data-[variant=line]/tabs-list:data-[state=active]:shadow-none dark:text-muted-foreground dark:hover:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  "group-data-[variant=line]/tabs-list:bg-transparent group-data-[variant=line]/tabs-list:data-[state=active]:bg-transparent dark:group-data-[variant=line]/tabs-list:data-[state=active]:border-transparent dark:group-data-[variant=line]/tabs-list:data-[state=active]:bg-transparent",
  "data-[state=active]:bg-background data-[state=active]:text-foreground dark:data-[state=active]:border-input dark:data-[state=active]:bg-input/30 dark:data-[state=active]:text-foreground",
  "after:absolute after:bg-foreground after:opacity-0 after:transition-opacity after:duration-(--motion-enter) after:ease-(--motion-ease) group-data-[orientation=horizontal]/tabs:after:inset-x-0 group-data-[orientation=horizontal]/tabs:after:bottom-[-5px] group-data-[orientation=horizontal]/tabs:after:h-0.5 group-data-[orientation=vertical]/tabs:after:inset-y-0 group-data-[orientation=vertical]/tabs:after:-right-1 group-data-[orientation=vertical]/tabs:after:w-0.5 group-data-[variant=line]/tabs-list:data-[state=active]:after:opacity-100"
)

// A segment of the pill: as tall as the pill, 1ch of padding round a label,
// square round a 13px icon. The chosen segment's button is drawn by the list
// under it; a segment shows only its text: the secondary step, the primary
// when chosen or under the pointer. The colour changes over the same time
// and curve as the button's slide, Перемещение, so a label lights as the
// button arrives.
const chromeTriggerClasses =
  "relative inline-flex h-[var(--tabs-pill-height)] min-w-[var(--tabs-pill-height)] shrink-0 items-center justify-center gap-1 rounded-1 px-[1ch] leading-none whitespace-nowrap text-muted-foreground outline-none motion-safe:transition-colors motion-safe:duration-(--motion-move) motion-safe:ease-(--motion-move-ease) hover:text-foreground focus-visible:outline-1 focus-visible:outline-solid focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:text-tertiary-foreground data-[state=active]:text-foreground has-[>svg:only-child]:px-0 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg.lucide]:size-[13px]"

function TabsTrigger({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  const variant = React.useContext(TabsListVariantContext)
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(variant === "chrome" ? chromeTriggerClasses : registryTriggerClasses, className)}
      {...props}
    />
  )
}

function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("flex-1 outline-none", className)}
      {...props}
    />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants }
