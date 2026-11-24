// A collection's name renamed on its pill in the graph (SPEC_GRAPH_VIEW.md,
// «Меню коллекции и переименование на месте»; user's decision of
// 24.11.2026). The field takes the pill's place and look: the canvas stops
// drawing that pill while the field is open, and the field is drawn with the
// pill's own contract (DESIGN_SYSTEM.md, «Подпись коллекции на графе») in
// its highlighted state, the state of a pill in focus. The edit is the
// top row's (`useNameEdit`, as `ChromeNameField`): Enter and leaving the
// field save, Escape keeps the old name, a refused name shakes the field and
// its reason stands under it.
//
// Where the field stands is the graph's business: it moves the anchor in the
// canvas's own frame (GraphView, `placeNameAnchor`), so the field follows its
// pill through zoom, pan and the layout's motion with no clock of its own.

import { useEffect, useRef, type Ref } from "react";
import { NAME_REFUSED_SHAKE_MS, type NameEdit } from "@/hooks/useNameEdit";
import { SYSTEM_SANS_STACK } from "@/lib/fontChoice";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

export function GraphCollectionNameField({
  anchorRef,
  label,
  editing,
  restWidth,
  edit,
}: {
  /** The box the graph places on the pill, frame by frame. */
  anchorRef: Ref<HTMLDivElement>;
  /** The collection's name at rest, the field's first text. */
  label: string;
  /** The field is open. Closed, the anchor stays while a refusal's reason
   *  stands under the pill. */
  editing: boolean;
  /** The pill's width in CSS pixels: the anchor's while the field is closed,
   *  so the reason starts where the pill does. */
  restWidth: number;
  edit: NameEdit;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  // Once per field: it opens with the whole name selected, as a rename from
  // a menu does in Finder, and the edit begins.
  useEffect(() => {
    const input = inputRef.current;
    if (!editing || !input) return;
    input.focus();
    input.select();
    edit.begin(input.value);
  }, [editing]);

  return (
    <Tooltip open={edit.notice !== null}>
      <TooltipTrigger asChild>
        <div
          ref={anchorRef}
          className={cn("absolute top-0 left-0 z-10", !editing && "pointer-events-none")}
          data-graph-collection-name-anchor=""
        >
          {editing ? (
            <input
              ref={inputRef}
              type="text"
              aria-label="Rename collection"
              aria-invalid={edit.notice !== null}
              defaultValue={label}
              readOnly={edit.refused}
              spellCheck={false}
              autoComplete="off"
              // The pill as it is drawn on the canvas, highlighted: 28 px
              // high, 12 px inside, fully round, the chrome's fill, a 1 px
              // line of `--component-fill-hover`, 14 px regular text of the
              // foreground in the canvas's own font. As wide as its text, as
              // the pill is (field-sizing, as the top row's field).
              className="block h-7 min-w-0 rounded-pill border border-component-fill-hover bg-chrome px-3 text-base font-normal text-foreground outline-none field-sizing-content"
              style={{ fontFamily: SYSTEM_SANS_STACK, animationDuration: `${NAME_REFUSED_SHAKE_MS}ms` }}
              data-graph-collection-name-input=""
              data-name-refused={edit.refused ? "" : undefined}
              onPointerDown={(event) => event.stopPropagation()}
              // The field's own text menu, not the graph's refusal of one.
              onContextMenu={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.stopPropagation();
                  edit.submit(event.currentTarget.value);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  edit.cancel();
                }
              }}
              onChange={(event) => edit.change(event.currentTarget.value)}
              onBlur={(event) => edit.leave(event.currentTarget.value)}
            />
          ) : (
            <div aria-hidden="true" className="h-7" style={{ width: restWidth }} />
          )}
        </div>
      </TooltipTrigger>
      <TooltipContent
        align="start"
        // The anchor moves with the graph; the reason follows it frame by
        // frame while it stands.
        updatePositionStrategy="always"
        className="max-w-80 text-destructive"
        data-graph-collection-name-notice=""
      >
        {edit.notice}
      </TooltipContent>
    </Tooltip>
  );
}
