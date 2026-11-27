import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
  arrayMove,
} from "@dnd-kit/sortable";
import { GripVertical } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogCancel,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { MODAL_ERROR_CLASS } from "@/components/ui/modal-window";
import { thumbnailUrl } from "@/lib/assets";
import { getNavigationLabel } from "@/lib/displayTitle";
import { useSortableMove } from "@/lib/sortableMotion";
import { cn } from "@/lib/utils";
import type { LightElement } from "@/types";
import { ElementReferenceRow } from "./ElementReferenceRow";
import type { MicroPreviewModel } from "./MicroPreviewThumbnail";
import { SPACE_IDENTITY_IN_CLOUD_TEXT } from "@/lib/mediaAssetErrors";

interface MergeElementsDialogProps {
  open: boolean;
  selectedElements: readonly LightElement[];
  thumbsRootPath?: string;
  onOpenChange: (open: boolean) => void;
  onConfirm: (orderedSlugs: string[]) => Promise<void>;
}

export function MergeElementsDialog({
  open,
  selectedElements,
  thumbsRootPath,
  onOpenChange,
  onConfirm,
}: MergeElementsDialogProps) {
  const [orderedElements, setOrderedElements] = useState<readonly LightElement[]>([]);
  const [shownOpen, setShownOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The window takes the selection when it opens. The feed reloading under
  // the open window gives a new list, often in another order; the order the
  // window shows, and the person set, stays (SPEC_DEEP_AUDIT.md, Е1.7).
  if (open !== shownOpen) {
    setShownOpen(open);
    if (open) {
      setOrderedElements(selectedElements);
      setError(null);
      setSubmitting(false);
    }
  }
  const orderedSlugs = useMemo(() => orderedElements.map((element) => element.slug), [orderedElements]);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setOrderedElements((current) => {
      const oldIndex = current.findIndex((element) => element.slug === String(active.id));
      const newIndex = current.findIndex((element) => element.slug === String(over.id));
      if (oldIndex < 0 || newIndex < 0) return current;
      return arrayMove([...current], oldIndex, newIndex);
    });
  };

  const handleConfirm = async () => {
    if (orderedSlugs.length < 2) return;
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm(orderedSlugs);
      onOpenChange(false);
    } catch (err) {
      setError(mergeErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{mergeDialogTitle(orderedElements.length)}</DialogTitle>
          <DialogDescription>
            Drag to set the order. These elements go to the Trash; links to them now lead to the new element, even if you restore them.
          </DialogDescription>
        </DialogHeader>

        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={orderedSlugs} strategy={verticalListSortingStrategy}>
            <div className="max-h-[min(60vh,28rem)] overflow-y-auto pr-1" data-merge-elements-list="">
              <div className="flex flex-col gap-1">
                {orderedElements.map((element) => (
                  <MergeElementsDialogRow
                    key={element.slug}
                    element={element}
                    thumbsRootPath={thumbsRootPath}
                  />
                ))}
              </div>
            </div>
          </SortableContext>
        </DndContext>

        {error && <p className={MODAL_ERROR_CLASS}>{error}</p>}

        <DialogFooter>
          <DialogCancel disabled={submitting}>Cancel</DialogCancel>
          <Button
            type="button"
            disabled={submitting || orderedSlugs.length < 2}
            onClick={() => {
              void handleConfirm();
            }}
          >
            Merge
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function mergeDialogTitle(count: number): string {
  return `Merge ${count} ${count === 1 ? "element" : "elements"}`;
}

function MergeElementsDialogRow({
  element,
  thumbsRootPath,
}: {
  element: LightElement;
  thumbsRootPath?: string;
}) {
  // The rows make room by the level (SPEC_MOTION_LEVELS.md, М8).
  const move = useSortableMove();
  const {
    attributes,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: element.slug, transition: move });
  const style = {
    transform: transform
      ? `translate3d(${transform.x}px, ${transform.y}px, 0) scaleX(${transform.scaleX}) scaleY(${transform.scaleY})`
      : undefined,
    transition,
  };

  return (
    <div ref={setNodeRef} style={style} data-merge-elements-row="">
      <ElementReferenceRow
        label={getNavigationLabel(element)}
        preview={previewFromLightElement(element, thumbsRootPath)}
        leadingSlot={
          <button
            ref={setActivatorNodeRef}
            type="button"
            aria-label={`Reorder ${getNavigationLabel(element)}`}
            className="flex size-6 shrink-0 items-center justify-center rounded-1 text-muted-foreground outline-0 outline-transparent hover:text-foreground focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-component-fill-hover"
            {...attributes}
            {...listeners}
          >
            <GripVertical className="size-[13px]" />
          </button>
        }
        className={cn(isDragging && "opacity-60")}
      />
    </div>
  );
}

function mergeErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "kind" in error) {
    const kind = String((error as { kind: unknown }).kind);
    if (kind === "too_few_elements") return "Select at least two elements.";
    if (kind === "duplicate_slug") return "The merge list contains the same element twice.";
    if (kind === "element_not_found") return "One of the selected elements no longer exists.";
    if (kind === "element_not_mergeable") return "Collections cannot be merged.";
    if (kind === "space_identity_in_cloud") return SPACE_IDENTITY_IN_CLOUD_TEXT;
    if (kind === "source_changed") {
      return "An element changed outside Mine while merging. Nothing was merged; try again.";
    }
    if ("message" in error && typeof (error as { message: unknown }).message === "string") {
      return (error as { message: string }).message;
    }
    return `Merge failed: ${kind}`;
  }
  return String(error);
}

function previewFromLightElement(
  element: LightElement,
  thumbsRootPath?: string,
): MicroPreviewModel | null {
  if (!thumbsRootPath) return null;
  return {
    slug: element.slug,
    url: thumbnailUrl(thumbsRootPath, element.slug),
    text: element.element_kind === "article",
    hasThumb: true,
  };
}
