// The form of a settings page: the row with the page's name on the traffic
// lights' line, then groups, each a name over a box of rows.
//
// The row is the main window's top row, its line under it, and the name is set
// as the collection's name there (ChromeNameField): it says where the person
// is, stays while the page scrolls and is quieter than what is looked for on
// the page, the groups' names. In a box lines stand between the rows; groups
// are kept apart by space.
//
// Before the name stand the window's own back and forward, the tab bar's
// buttons, 8px from the navigation's line. The groups' names and the rows' labels share the left
// vertical, every control the right one.

import {
  useContext,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { ChromeActions, ChromeRow } from "@/components/ChromeRow";
import { ROW_SEPARATOR_CLASSES } from "@/components/MetadataRow";
import { PanelSection } from "@/components/PanelSection";
import { Button } from "@/components/ui/button";
import { useTextOverflow } from "@/components/ui/fade-text";
import { createLiftFadeMaskStyle, EDGE_FADE_WIDTH } from "@/lib/edgeFade";
import { cn } from "@/lib/utils";
import { useFoundSetting } from "./foundSetting";
import { PageStepsContext } from "./pageHistory";
import { SETTINGS, type SettingId } from "./settingsIndex";

/** The column the groups stand in: no wider than the eye follows from a label
 *  to its control. */
const COLUMN_CLASSES = "mx-auto w-full max-w-[720px]";
/** The text's vertical outside a box: a box's frame and its rows' inset. */
export const TEXT_INSET_CLASSES = "border-x border-transparent px-2";

const TOP_FADE = createLiftFadeMaskStyle(EDGE_FADE_WIDTH);

/** A scrolled box with no line over it: what has gone up dissolves at its
 *  top edge (DESIGN_SYSTEM.md, «Растворение кромок»). */
export function DissolvingScroll({ className, ...props }: ComponentProps<"div">) {
  const [scrolled, setScrolled] = useState(false);
  return (
    <div
      onScroll={(event) => setScrolled(event.currentTarget.scrollTop >= 1)}
      style={scrolled ? TOP_FADE : undefined}
      className={cn("min-h-0 flex-1 overflow-y-auto", className)}
      {...props}
    />
  );
}

export function SettingsPage({
  title,
  actions,
  children,
}: {
  /** What is chosen in the navigation, by the same name. */
  title: string;
  /** What acts on the page as a whole, at the right end of its name's line. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  const { back, forward } = useContext(PageStepsContext);
  return (
    <main aria-labelledby={titleId} className="flex min-w-0 flex-1 flex-col">
      <ChromeRow as="header" separator="bottom" data-top-row-surface="" data-tauri-drag-region className="justify-between gap-s3 pl-[var(--top-collection-pad-x)]">
        <div data-tauri-drag-region className="flex min-w-0 items-center">
          <div className="flex shrink-0 items-center gap-1">
            <Button variant="chrome" size="chrome-icon" aria-label="Back" disabled={!back} onClick={() => back?.()}>
              <ChevronLeft />
            </Button>
            <Button variant="chrome" size="chrome-icon" aria-label="Forward" disabled={!forward} onClick={() => forward?.()}>
              <ChevronRight />
            </Button>
          </div>
          <h1 id={titleId} className="pointer-events-none min-w-0 truncate px-2 font-mono text-sm font-normal leading-6 text-muted-foreground">{title}</h1>
        </div>
        {actions && <ChromeActions>{actions}</ChromeActions>}
      </ChromeRow>
      <div className="min-h-0 flex-1 overflow-y-auto px-s3 pb-s4 pt-s2">
        <div className={cn(COLUMN_CLASSES, "flex flex-col gap-s4")}>{children}</div>
      </div>
    </main>
  );
}

/** Rows that belong together: their name, and the box they stand on. */
export function SettingsGroup({
  heading,
  note,
  setting,
  children,
  ...props
}: Omit<HTMLAttributes<HTMLElement>, "children"> & {
  heading: string;
  /** Beside the heading, at the controls' end. */
  note?: ReactNode;
  /** The search leads to the group as a whole. */
  setting?: SettingId;
  children: ReactNode;
}) {
  const headingId = useId();
  const { ref, found } = useFoundSetting<HTMLElement>(setting);
  return (
    <section ref={ref} aria-labelledby={headingId} {...props}>
      <div className={cn(TEXT_INSET_CLASSES, "flex h-row items-center justify-between gap-s3 text-base")}>
        <h2 id={headingId} className="min-w-0 truncate font-semibold">{heading}</h2>
        {note !== undefined && <span className="shrink-0 text-muted-foreground">{note}</span>}
      </div>
      <PanelSection className={cn("p-0", found && "state-active")}>{children}</PanelSection>
    </section>
  );
}

/** The line between two rows of a box, on the text's verticals. */
export const ROW_LINE_CLASSES = cn(ROW_SEPARATOR_CLASSES, "after:left-2 after:right-2");

/** A row of a box: 40px, everything in it 8px off the box's sides, the line
 *  under it a part of its height. */
export function SettingBox({
  setting,
  className,
  ...props
}: ComponentProps<"div"> & {
  /** What the search calls the row. */
  setting?: string;
}) {
  const { ref, found } = useFoundSetting<HTMLDivElement>(setting);
  return (
    <div
      ref={ref}
      data-setting={setting}
      data-found={found ? "" : undefined}
      className={cn(
        ROW_LINE_CLASSES,
        "flex min-h-10 items-center justify-between gap-s3 px-2 pb-px text-base",
        found && "state-active",
        className,
      )}
      {...props}
    />
  );
}

export function SettingRow({
  setting,
  label = setting && SETTINGS[setting].label,
  controlId,
  children,
}: {
  setting?: SettingId;
  /** The row's name, when the search has none of its own for it. */
  label?: string;
  /** The control the name itself answers for, when pressed. */
  controlId?: string;
  children: ReactNode;
}) {
  return (
    <SettingBox setting={setting}>
      {controlId === undefined
        ? <span className="shrink-0">{label}</span>
        : <label htmlFor={controlId} className="shrink-0">{label}</label>}
      <div className="flex min-w-0 flex-1 items-center justify-end">{children}</div>
    </SettingBox>
  );
}

/** What the page's subject is, nothing to set: the value is in the second step
 *  of the text, which no control's value is. */
export function FactRow({ setting, children }: { setting: SettingId; children: ReactNode }) {
  return (
    <SettingRow setting={setting}>
      <span className="min-w-0 flex-1 truncate text-right text-muted-foreground">{children}</span>
    </SettingRow>
  );
}

/** Words in a box's own row, no setting: a refusal, or what an action did. */
export function GroupNote({ error = false, children }: { error?: boolean; children: ReactNode }) {
  return (
    <p
      role={error ? "alert" : "status"}
      className={cn("flex min-h-10 items-center px-2 py-1.5 text-base", error ? "text-destructive" : "text-muted-foreground")}
    >
      {children}
    </p>
  );
}

/** A name in one line: cut, it is told whole to the pointer resting on it. */
export function OneLine({ text, dissolve = false }: { text: string; dissolve?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const cut = useTextOverflow(ref, text) === "overflow";
  return (
    <span
      ref={ref}
      // The strip's dissolve in the ellipsis's place (fade-text.tsx).
      data-fade-text={dissolve ? "" : undefined}
      data-overflow={dissolve && cut ? "true" : undefined}
      className={cn("min-w-0", dissolve ? "-my-[0.25em] overflow-hidden whitespace-nowrap py-[0.25em]" : "truncate")}
      title={cut ? text : undefined}
    >
      {text}
    </span>
  );
}

/** A button of this window: as tall as every other control in it. */
export function SettingButton({ className, ...props }: ComponentProps<typeof Button>) {
  return <Button size="xs" className={cn("text-base", className)} {...props} />;
}
