// Shared metadata-row language: mono muted label on the left, sans value on
// the right, a hairline separator under every row except the last. Owned by
// the Detail metadata panel and reused by the search-overlay metadata panel —
// one visual contract for "metadata about an element" everywhere.

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export const METADATA_LABEL_CLASSES =
  "whitespace-nowrap font-mono text-sm leading-4 text-muted-foreground";
export const METADATA_VALUE_BASE_CLASSES =
  "block min-w-0 font-sans text-sm leading-4 text-foreground";

/** The hairline under every row but the last; where it stands under the row
 *  is the row's own (`after:bottom-*`). */
const SEPARATOR_CLASSES =
  "relative after:absolute after:left-0 after:right-0 after:border-t after:border-border last:after:hidden";
/** The hairline on the bottom edge of a box's row. */
export const ROW_SEPARATOR_CLASSES = `${SEPARATOR_CLASSES} after:bottom-0`;

/** Clickable metadata value (e.g. Source domain): plain text, underline on
 *  hover and in the keyboard's focus, its focus look (DESIGN_SYSTEM.md,
 *  «Своя рамка фокуса у каждого элемента»). */
export function MetadataLinkValue({
  value,
  onClick,
}: {
  value: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      // Leaves the app for the browser, which is the one thing the pointing
      // hand means in macOS. Controls that act inside Mine keep the arrow.
      className={cn(
        METADATA_VALUE_BASE_CLASSES,
        "w-full cursor-pointer truncate text-right outline-none hover:underline focus-visible:underline",
      )}
      title={value}
    >
      {value}
    </button>
  );
}

/**
 * How rows stack. `row`: a row of a surface (the open element's metadata box),
 * 32 px with its line centered, the separator on its bottom edge; a wrapped
 * value grows it. `compact`: lines 8 px apart with the separator between
 * them, for a column that holds no plates (the search preview).
 */
export type MetadataRowSpacing = "row" | "compact";

const METADATA_ROW_SPACING_CLASSES: Record<MetadataRowSpacing, string> = {
  row: "py-plate after:bottom-0",
  compact: "pb-2 after:bottom-1 last:pb-0",
};

interface MetadataRowProps {
  label: string;
  children: ReactNode;
  spacing?: MetadataRowSpacing;
}

export function MetadataRow({
  label,
  children,
  spacing = "row",
}: MetadataRowProps) {
  return (
    <div
      className={cn(
        "grid w-full grid-cols-[max-content_minmax(0,1fr)] items-start gap-x-4",
        SEPARATOR_CLASSES,
        METADATA_ROW_SPACING_CLASSES[spacing],
      )}
      data-metadata-row
      data-metadata-row-spacing={spacing}
    >
      <div className={METADATA_LABEL_CLASSES}>
        {label}
      </div>
      <div className="min-w-0 text-right">{children}</div>
    </div>
  );
}
