import type { WordWidths } from "@/types/fontMetrics";

/** The word widths of the name and of the heading and text after it, none
 *  measured: for tests of the title, text and author lines, which show no
 *  name (SPEC_FEED_DISPLAY.md, Д32). */
export const NAME_NOT_MEASURED: Pick<
  WordWidths,
  | "name"
  | "nameNoSpaceBefore"
  | "headingAfterName"
  | "headingAfterNameNoSpaceBefore"
  | "previewAfterName"
  | "previewAfterNameNoSpaceBefore"
> = {
  name: [],
  nameNoSpaceBefore: [],
  headingAfterName: [],
  headingAfterNameNoSpaceBefore: [],
  previewAfterName: [],
  previewAfterNameNoSpaceBefore: [],
};
