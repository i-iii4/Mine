import { useCallback, useState } from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { MemoryRouter } from "react-router";
import { Sidebar, SidebarTagRowDragPreview } from "@/components/Sidebar";
import { collectionMove, type CollectionMove } from "@/lib/collectionOrder";
import { sidebarPointerWithin } from "@/lib/sidebarDndCollision";
import { writeSidebarWidth } from "@/lib/sidebarWidth";
import {
  tagRowDropAnimation,
  TAG_ROW_OVERLAY_MODIFIERS,
} from "@/lib/tagRowDragOverlay";
import type { PreviewElement, TagCount } from "@/types";

/// Browser-audit route for the collection-reorder gesture.
///
/// It mounts the production pieces — Sidebar, sensors, collision detection,
/// overlay dressing, the move a drop makes (`collectionMove`) — around a stub
/// of `move_collection`, so the Playwright audit measures the same gesture the
/// app ships, minus the vault round trip. The stub applies each move as the
/// backend does (SPEC_COLLECTION_ORDER.md, КП9) and lists the moves on the
/// route, so the audit checks what a drop sends as well as where it lands.

/** The sidebar's width on this page, written as useSidebarResize writes it
 *  (sidebarWidth.ts): the parts laid out by it take it from there. Wide
 *  enough for the table's rows with their thumbnail strips, which the drag's
 *  overlay carries: below the compact threshold the sidebar is the List,
 *  names alone. */
const AUDIT_SIDEBAR_WIDTH = "420px";
writeSidebarWidth(AUDIT_SIDEBAR_WIDTH);

const AUDIT_TAGS: TagCount[] = Array.from({ length: 12 }, (_, index) => ({
  tag: `c${String(index).padStart(2, "0")}-collection`,
  count: (index * 7) % 43,
}));

const AUDIT_PREVIEWS = new Map<string, PreviewElement[]>(
  AUDIT_TAGS.map((tc, index) => [
    tc.tag,
    Array.from({ length: 3 }, (_, slot) => ({
      slug: `${tc.tag}-element-${slot}`,
      url: `/feed-scroll-audit/audit-${(index + slot) % 6}.svg`,
      text: false,
      hasThumb: true,
    })),
  ]),
);

/** `move_collection` as the backend applies it (SPEC_COLLECTION_ORDER.md,
 *  КП9): `tag` taken out and put right under `after`, or first. */
function movedCollection(tags: readonly TagCount[], { tag, after }: CollectionMove): TagCount[] {
  const moved = tags.find((tc) => tc.tag === tag);
  if (moved === undefined) return [...tags];
  const rest = tags.filter((tc) => tc.tag !== tag);
  rest.splice(after === null ? 0 : rest.findIndex((tc) => tc.tag === after) + 1, 0, moved);
  return rest;
}

function SidebarReorderAuditScene() {
  const [tags, setTags] = useState(AUDIT_TAGS);
  const [moves, setMoves] = useState<CollectionMove[]>([]);
  const [activeDragTag, setActiveDragTag] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
  );

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const id = String(event.active.id);
    if (id.startsWith("tag:")) {
      setActiveDragTag(id.slice(4));
    }
  }, []);

  const handleDragEnd = useCallback((event: DragEndEvent) => {
    setActiveDragTag(null);
    const activeId = String(event.active.id);
    const overId = event.over ? String(event.over.id) : null;
    if (!overId || !activeId.startsWith("tag:") || !overId.startsWith("tag:")) return;
    // The move App.handleReorderTag sends, applied by the stub at once.
    const gesture = collectionMove(tags.map((tc) => tc.tag), activeId.slice(4), overId.slice(4));
    if (gesture === null) return;
    setTags(movedCollection(tags, gesture.move));
    setMoves((current) => [...current, gesture.move]);
  }, [tags]);

  const handleDragCancel = useCallback(() => {
    setActiveDragTag(null);
  }, []);

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={sidebarPointerWithin}
      autoScroll={{ canScroll: (el) => el.hasAttribute("data-sidebar-scroll") }}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <div
        className="flex h-screen w-screen bg-background text-foreground"
        data-sidebar-reorder-audit-route=""
        data-sidebar-reorder-audit-moves={JSON.stringify(moves)}
      >
        <Sidebar
          collapsed={false}
          widthAnimating={false}
          vaultPath="/tmp/mine-sidebar-reorder-audit"
          orderedTags={tags}
          channelPreviews={AUDIT_PREVIEWS}
          totalElements={AUDIT_TAGS.reduce((sum, tc) => sum + tc.count, 0)}
          isDropDragging={false}
          isTagDragging={activeDragTag !== null}
          isCreatingChannel={false}
          onSetCreatingChannel={() => {}}
          onDeleteTag={() => {}}
          onRenameTag={() => {}}
          onCreateChannel={() => {}}
        />
        <main className="flex-1" />
      </div>
      <DragOverlay
        dropAnimation={tagRowDropAnimation()}
        modifiers={TAG_ROW_OVERLAY_MODIFIERS}
        style={{ pointerEvents: "none" }}
      >
        {activeDragTag && (
          <SidebarTagRowDragPreview
            label={activeDragTag}
            count={tags.find((tc) => tc.tag === activeDragTag)?.count ?? 0}
            elements={AUDIT_PREVIEWS.get(activeDragTag) ?? []}
          />
        )}
      </DragOverlay>
    </DndContext>
  );
}

export function SidebarReorderAuditRoute() {
  // Sidebar rows are NavLink and need a router above them.
  return (
    <MemoryRouter initialEntries={["/"]}>
      <SidebarReorderAuditScene />
    </MemoryRouter>
  );
}
