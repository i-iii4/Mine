// SPEC_ELEMENT_PEEK.md, О3, О8: the open element in a frame of its own,
// the element's window. Where the element's panel stands is decided by the place
// the window has, not by the window's width, and the window narrows to the
// content with the panel under it: the element tells the window its content's
// width, the window tells the element its layout. The full page is the same
// frame with no window round it (О17); outside it (a test) there is no frame
// and the element decides by its own width.

import { createContext, useContext } from "react";
import type { DetailLayoutMode } from "@/lib/detailLayout";

export interface DetailFrame {
  /** The layout the window's place decides; null until the element told the
   *  window its content's width. */
  layout: DetailLayoutMode | null;
  /** The element's drawn content's full width (Р1) and its inset, px. */
  report(contentWidth: number, padPx: number): void;
  /** The window is laid out as the full page, on its way to it and standing
   *  as it (SPEC_ELEMENT_PEEK.md, О17, п. 5): the element lays itself out as
   *  the full page does, by its own width and the app window's height, so the
   *  window's last frame is the full page's first. */
  fullPage?: boolean;
  /** The element stands as the full page: no window's surface lies round it,
   *  so it covers the feed with its own and takes the press itself. */
  ownSurface?: boolean;
}

export const DetailFrameContext = createContext<DetailFrame | null>(null);

/** The frame the open element stands in, if any. */
export function useDetailFrame(): DetailFrame | null {
  return useContext(DetailFrameContext);
}
