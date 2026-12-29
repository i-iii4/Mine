// The box a group stands on: the open element's panel (its metadata, Related
// notes, the associations) and the settings window's groups. One surface, one
// heading row and one row of buttons for both (DESIGN_SYSTEM.md, «Система
// отступов поверхностей»): what is a plate (a row's light, a button's face)
// stands the surface's inset off the frame, what has no plate under it stands
// the plate's inset further in.

import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

/** The heading over a box's rows: a row tall, 8 px off the frame. The words'
 *  size and colour are the place's own. */
export const PANEL_SECTION_HEADING_CLASSES = "flex h-row min-w-0 items-center px-surface";

/** Buttons standing on the box, not in a row, keep 8 px off its edge like the
 *  feed element's and the chrome's buttons (user's decision of 08.10.2026):
 *  the box's 4 plus their own 4. Still 4 apart and 4 under the last row. */
export const PANEL_SECTION_ACTIONS_CLASSES = "m-surface flex min-w-0 items-center gap-surface";

export function PanelSection({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return (
    <section
      className={cn("overflow-hidden rounded-[var(--radius-element)] border border-border bg-card p-surface", className)}
      {...props}
    />
  );
}
