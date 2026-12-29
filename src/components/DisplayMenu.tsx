// The Display button at the right of the second chrome row and its panel
// (SPEC_FEED_DISPLAY.md, Д1 to Д4). One button with one look in every view;
// the view on screen decides what the panel holds: the feed's options in Grid
// (FeedDisplayMenu), the graph's links in Graph (GraphDisplayMenu,
// SPEC_GRAPH_VIEW.md, «Панель графа»). The panel is described as data
// (src/lib/displayMenu.ts) and opens in the menu panel when the menu mode is
// `window`, else on the page (SPEC_MENU_WINDOW.md, Г2).

import { Settings2 } from "lucide-react";
import { useCallback, useMemo, useRef } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useSpecMenu } from "@/hooks/useSpecMenu";
import { useTopChromeTriggerInteraction } from "@/hooks/useTopChromeTriggerInteraction";
import { displaySpec, type DisplayGroups } from "@/lib/displayMenu";
import { menuPlateOf } from "@/lib/floatingLayer";
import { lastInputIsKey } from "@/lib/motionInput";
import { useToolbarButtonPlate } from "@/lib/toolbarButtons";
import type { MenuAction, MenuAnswer } from "@/types";
import { MenuSpecView } from "./MenuSpecView";

/** Which view's options the panel holds. */
export type DisplayPanel = "feed" | "graph";

/**
 * The standard chrome icon button with a command menu aligned to its right
 * edge. The panel holds the view's own groups.
 */
export function DisplayMenu({ panel, view }: { panel: DisplayPanel; view: DisplayGroups }) {
  const plate = useToolbarButtonPlate();
  // What the press asks for when it lets go: the trigger opens on its click
  // (useTopChromeTriggerInteraction.ts).
  const pointerOpenRef = useRef<() => void>(() => undefined);
  const { triggerProps, handleCloseAutoFocus } = useTopChromeTriggerInteraction({
    deferPointerOpen: true,
    onPointerOpen: () => pointerOpenRef.current(),
  });

  // The sidebar has no choices here: its columns and its look below the
  // compact threshold, the List, are fixed (user's decisions of 15.11.2026).
  // What is the whole app's, the feed's spacing and the open element's view,
  // is chosen in the settings window (user's decision of 29.12.2026).
  const spec = useMemo(() => displaySpec(view.groups), [view.groups]);

  // A choice applies at once and the panel stays open (Д3): the setting's
  // owner changes it, and the panel follows the new description.
  const applyView = view.apply;
  const act = useCallback(async (action: MenuAction): Promise<MenuAnswer> => {
    applyView(action);
    return { kind: "done" };
  }, [applyView]);

  const menu = useSpecMenu({ spec, act });

  const setOpen = (next: boolean) => {
    const button = triggerProps.ref.current;
    if (!next || button === null) {
      menu.hide();
      return;
    }
    // Asked for now, in the input's handler (МО19).
    menu.show({
      rect: menuPlateOf(button).getBoundingClientRect(),
      opener: { kind: "plate" },
      byKey: lastInputIsKey(),
      contextMenu: false,
    });
  };
  pointerOpenRef.current = () => setOpen(!menu.open);

  return (
    <DropdownMenu
      open={menu.onPage}
      onOpenChange={setOpen}
    >
      <DropdownMenuTrigger asChild>
        <Button
          {...triggerProps}
          aria-label="Display options"
          variant="chrome"
          size="chrome-icon"
          plate={plate}
          data-display-trigger={panel}
          // The panel is open in the menu panel: the button looks as it
          // does with its panel open on the page.
          {...(menu.inPanel ? { "data-state": "open", "aria-expanded": true } : {})}
        >
          <Settings2 aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        onCloseAutoFocus={handleCloseAutoFocus}
        data-display-panel={panel}
      >
        <MenuSpecView spec={spec} dispatch={act} open={menu.onPage} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
