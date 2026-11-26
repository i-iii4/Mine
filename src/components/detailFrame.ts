// SPEC_ELEMENT_PEEK.md, О3, О8: the open element in a frame of its own,
// the element's window. Where the element's panel stands is decided by the place
// the window has, not by the window's width, and the window narrows to the
// content with the panel under it: the element tells the window its content's
// width, the window tells the element its layout. Outside the window (the full
// page, a test) there is no frame and the element decides by its own width.

import { createContext, useContext } from "react";
import type { DetailLayoutMode } from "@/lib/detailLayout";

export interface DetailFrame {
  /** The layout the window's place decides; null until the element told the
   *  window its content's width. */
  layout: DetailLayoutMode | null;
  /** The element's drawn content's full width (Р1) and its inset, px. */
  report(contentWidth: number, padPx: number): void;
  /** The window stands for the full page on its way to it (SPEC_ELEMENT_PEEK.md,
   *  О17, п. 5): the element lays itself out as the full page does, by its own
   *  width and the app window's height, so the window's last frame is the
   *  full page's first. */
  fullPage?: boolean;
}

export const DetailFrameContext = createContext<DetailFrame | null>(null);

/** The frame the open element stands in, if any. */
export function useDetailFrame(): DetailFrame | null {
  return useContext(DetailFrameContext);
}
