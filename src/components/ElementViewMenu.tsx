// «Element view» in the Display panel, Full page or Peek (SPEC_ELEMENT_PEEK.md,
// О1; user's requests of 23.10.2026; src/lib/elementView.ts): the group as
// data, for the panel's one description (src/lib/displayMenu.ts).

import { useCallback, useMemo } from "react";
import {
  ELEMENT_VIEWS,
  ELEMENT_VIEW_LABELS,
  ELEMENT_VIEW_STORAGE_KEY,
  PEEK_WIDTHS,
  PEEK_WIDTH_LABELS,
  PEEK_WIDTH_STORAGE_KEY,
  setElementView,
  setPeekWidth,
  useElementView,
  usePeekWidth,
} from "@/lib/elementView";
import { chosenValue, displayChoice, labelledChoices, type DisplayGroups } from "@/lib/displayMenu";
import { broadcastSettingsChange } from "@/lib/settingsChanged";
import type { MenuAction } from "@/types";

export const ELEMENT_VIEW_ID = "element-view";
export const PEEK_WIDTH_ID = "peek-width";

const VIEW_CHOICES = labelledChoices(ELEMENT_VIEWS, ELEMENT_VIEW_LABELS);
const WIDTH_CHOICES = labelledChoices(PEEK_WIDTHS, PEEK_WIDTH_LABELS);

/**
 * The group of the open element's view, named by its caption, and under it the
 * Peek window's width, only while Peek is chosen (О3). The panel may grow
 * by the width's rows while it is open: its largest holds them.
 */
export function useElementViewGroups(): DisplayGroups {
  const elementView = useElementView();
  const peekWidth = usePeekWidth();

  const groups = useMemo(() => {
    const view = displayChoice(ELEMENT_VIEW_ID, "Element view", elementView, VIEW_CHOICES);
    const width = displayChoice(PEEK_WIDTH_ID, "Peek width", peekWidth, WIDTH_CHOICES);
    return { now: [elementView === "peek" ? [...view, ...width] : view], largest: [[...view, ...width]] };
  }, [elementView, peekWidth]);

  const apply = useCallback((action: MenuAction): boolean => {
    const view = chosenValue(action, ELEMENT_VIEW_ID, VIEW_CHOICES);
    if (view !== null) {
      setElementView(view);
      broadcastSettingsChange(ELEMENT_VIEW_STORAGE_KEY);
      return true;
    }
    const width = chosenValue(action, PEEK_WIDTH_ID, WIDTH_CHOICES);
    if (width !== null) {
      setPeekWidth(width);
      broadcastSettingsChange(PEEK_WIDTH_STORAGE_KEY);
      return true;
    }
    return false;
  }, []);

  return useMemo(() => ({ groups: groups.now, largest: groups.largest, apply }), [groups, apply]);
}
