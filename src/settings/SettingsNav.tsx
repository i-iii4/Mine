// The settings window's navigation, from the window's top edge down: the
// traffic lights' line, the search, the app's two pages, then the spaces under
// their name, in the person's order, which a drag changes. The search stays;
// all under it scrolls. Adding a space is the button in the spaces' own line,
// as New Collection is over the collections.

import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Plus } from "lucide-react";
import { useEffect, useRef, type ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { useSortableMove } from "@/lib/sortableMotion";
import { cn } from "@/lib/utils";
import type { SpaceEntry } from "@/types";
import { DissolvingScroll, OneLine } from "./SettingsPage";
import { NAV_GROUP_CLASSES, NAV_HEADING_CLASSES, NAV_ROW_CLASSES, NavIcon, NavSearch } from "./NavSearch";
import type { SearchResult, SettingsNavPage } from "./settingsIndex";
import { spaceKey, type Spaces } from "./useSpaces";

function NavRow({
  current = false,
  unavailable = false,
  className,
  children,
  ...props
}: ComponentProps<"button"> & {
  /** Its page is the one shown. */
  current?: boolean;
  /** Its folder is not there: the tertiary step, as everything unavailable
   *  (`data-disabled` keeps the step, global.css), though the row still opens
   *  its page. */
  unavailable?: boolean;
}) {
  return (
    <button
      type="button"
      aria-current={current ? "true" : undefined}
      data-disabled={unavailable && !current ? "" : undefined}
      className={cn(
        NAV_ROW_CLASSES,
        current && "state-active",
        unavailable && !current ? "text-tertiary-foreground hover:text-muted-foreground" : "text-foreground",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

function SpaceNavRow({ space, current, onChoose }: { space: SpaceEntry; current: boolean; onChoose: () => void }) {
  // The rows make room by the level (SPEC_MOTION_LEVELS.md, М8).
  const move = useSortableMove();
  const { setNodeRef, listeners, transform, transition, isDragging } =
    useSortable({ id: space.path, transition: move });
  // The window may open on a space past the fold of a long list.
  const row = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    if (current) row.current?.scrollIntoView({ block: "nearest" });
  }, [current]);
  return (
    <li
      ref={(node) => {
        row.current = node;
        setNodeRef(node);
      }}
      {...listeners}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      // The row in hand looks as a collection's does (SidebarTagRowDragPreview).
      className={cn(isDragging && "relative z-10 rounded-1 bg-chrome shadow-md outline-1 -outline-offset-1 outline-border")}
    >
      <NavRow
        current={current}
        unavailable={!space.available}
        data-settings-space={space.path}
        onClick={onChoose}
      >
        <OneLine dissolve text={space.name} />
        {!space.available && <span className="sr-only">, unavailable</span>}
      </NavRow>
    </li>
  );
}

export function SettingsNav({
  page,
  list,
  onChoose,
  onFind,
}: {
  /** The page shown; null while the asked space is being found. */
  page: SettingsNavPage | null;
  list: Spaces;
  onChoose: (page: SettingsNavPage) => void;
  /** A result of the search was chosen. */
  onFind: (result: SearchResult) => void;
}) {
  const sensors = useSensors(
    // distance 8 keeps plain clicks as choices; only a real drag reorders.
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
  );
  const spaces = list.spaces ?? [];

  const drop = ({ active, over }: DragEndEvent) => {
    if (over) list.move(String(active.id), String(over.id));
  };

  return (
    <nav
      aria-label="Settings sections"
      data-settings-nav=""
      className="flex w-[176px] shrink-0 flex-col border-r border-sidebar-border bg-[var(--settings-nav-fill,var(--chrome))]"
    >
      {/* The traffic lights stand here, centered as in the main window
          (commands/settings.rs, the compact title bar). */}
      <div data-tauri-drag-region data-traffic-light-reserve="" className="h-10 shrink-0" />
      <NavSearch list={list} onChoose={onFind}>
        <DissolvingScroll className="flex scroll-py-s2 flex-col gap-s3 px-s2 pb-s2" data-settings-spaces="">
          <div className={NAV_GROUP_CLASSES}>
            <NavRow current={page?.kind === "general"} onClick={() => onChoose({ kind: "general" })}><NavIcon kind="general" />General</NavRow>
            <NavRow current={page?.kind === "shortcuts"} onClick={() => onChoose({ kind: "shortcuts" })}><NavIcon kind="shortcuts" />Shortcuts</NavRow>
          </div>
          <div className={NAV_GROUP_CLASSES}>
            <div className={cn(NAV_HEADING_CLASSES, "group/spaces justify-between pr-0")}>
              <h2 id="settings-spaces" className="font-normal">Spaces</h2>
              {/* Shown to the pointer over the heading and to the keyboard; a
                  list with nothing in it keeps it in sight. */}
              <Button
                variant="chrome"
                size="chrome-icon"
                aria-label="Add space"
                className={cn(list.spaces?.length !== 0 && "opacity-0 focus-visible:opacity-100 group-hover/spaces:opacity-100")}
                onClick={() => void list.add()}
              >
                <Plus />
              </Button>
            </div>
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={drop}>
              <SortableContext items={spaces.map((space) => space.path)} strategy={verticalListSortingStrategy}>
                <ul aria-labelledby="settings-spaces" className={NAV_GROUP_CLASSES}>
                  {spaces.map((space) => {
                    const key = spaceKey(space);
                    return (
                      <SpaceNavRow
                        key={key}
                        space={space}
                        current={page?.kind === "space" && page.key === key}
                        onChoose={() => onChoose({ kind: "space", key })}
                      />
                    );
                  })}
                </ul>
              </SortableContext>
            </DndContext>
            {list.error && <p role="alert" className="px-plate py-1.5 text-base text-destructive">{list.error}</p>}
          </div>
        </DissolvingScroll>
      </NavSearch>
    </nav>
  );
}
