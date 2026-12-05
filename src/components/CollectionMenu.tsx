// The menu of a collection, opened by a right click on it: on its row in the
// sidebar and on its pill in the graph (SPEC_MENU_WINDOW.md, Г4;
// SPEC_GRAPH_VIEW.md, «Меню коллекции и переименование на месте»). One
// description (`collectionRowSpec`), one set of commands for both places:
// Rename starts the rename where the menu was opened, Reveal in Finder shows
// the collection's page, Delete asks `Delete collection?` first. The menu
// opens in the menu panel when the menu mode is `window`, else on the page
// (`SpecPointMenu`).

import { useCallback, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { collectionPagePath } from "@/lib/commands";
import { collectionRowMenuItemId, collectionRowSpec } from "@/lib/collectionRowMenu";
import { revealInFinder } from "@/lib/systemActions";
import type { MenuAction, MenuAnswer } from "@/types";
import { SpecPointMenu, type SpecPointMenuHandle } from "./SpecPointMenu";

/** The collection a menu is opened for. */
export interface CollectionMenuTarget {
  /** The collection's ref, as the sidebar's rows and the graph's nodes
   *  carry it. */
  tag: string;
  /** Its name as the person reads it. */
  label: string;
}

export interface CollectionMenuHandle {
  /** Open the menu of `target` at `point` of the page, in the input's own
   *  handler. */
  open: (point: { x: number; y: number }, target: CollectionMenuTarget) => void;
  /** Its owner takes the menu away. */
  close: () => void;
}

/**
 * The menu of a collection. It stays mounted and opens through its handle,
 * for whichever collection the owner names at that moment: the sidebar's row
 * names its own, the graph the pill under the pointer.
 */
export function CollectionMenu({
  handleRef,
  onRename,
  onDelete,
  onOpenElsewhere,
}: {
  handleRef: Ref<CollectionMenuHandle>;
  /** Open the collection in a new tab, or with `newWindow` in a new window;
   *  none where there is no tab to open (SPEC_TABS.md, В82). */
  onOpenElsewhere?: (tag: string, newWindow: boolean) => void;
  /** Rename was chosen: the owner turns the name into its field. */
  onRename: (target: CollectionMenuTarget) => void;
  /** `Delete collection?` was confirmed for the collection `tag`. */
  onDelete: (tag: string) => void;
}) {
  const menuRef = useRef<SpecPointMenuHandle>(null);
  // Read by the opening and by a choice when they come: the menu's target is
  // named in the same handler that opens it, before any render.
  const targetRef = useRef<CollectionMenuTarget | null>(null);
  // The collection's page, looked up as its menu opens: `undefined` until the
  // answer. Every collection is a page (a collection exists only as one), so
  // null comes only from a race with the page deleted outside Mine, or from
  // a name several pages share; the watcher then updates the list
  // (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К10).
  const [pagePath, setPagePath] = useState<string | null | undefined>(undefined);
  // Only the answer for the latest opening may speak: one menu serves every
  // pill of the graph.
  const lookup = useRef(0);
  const findPage = useCallback((open: boolean) => {
    if (!open) return;
    const target = targetRef.current;
    if (!target) return;
    const sequence = ++lookup.current;
    setPagePath(undefined);
    collectionPagePath(target.tag).then(
      (path) => {
        if (sequence === lookup.current) setPagePath(path);
      },
      () => {
        if (sequence === lookup.current) setPagePath(null);
      },
    );
  }, []);
  const opensElsewhere = onOpenElsewhere !== undefined;
  const spec = useMemo(() => collectionRowSpec({ pageFound: Boolean(pagePath), opensElsewhere }), [pagePath, opensElsewhere]);
  // The collection `Delete collection?` asks about; kept after the window
  // closes, so its words stay while it fades.
  const [deleting, setDeleting] = useState<CollectionMenuTarget | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const act = async (action: MenuAction): Promise<MenuAnswer> => {
    const target = targetRef.current;
    if (!target) return { kind: "done" };
    switch (collectionRowMenuItemId(action)) {
      case "open-tab":
        onOpenElsewhere?.(target.tag, false);
        break;
      case "open-window":
        onOpenElsewhere?.(target.tag, true);
        break;
      case "rename":
        onRename(target);
        break;
      // The collection is a page in the folder: it opens where the elements'
      // Reveal in Finder opens theirs, with the space's icon.
      case "reveal":
        if (pagePath) revealInFinder(pagePath);
        break;
      case "delete":
        setDeleting(target);
        setDeleteOpen(true);
        break;
      case null:
        break;
    }
    return { kind: "done" };
  };

  useImperativeHandle(handleRef, () => ({
    open: (point, target) => {
      targetRef.current = target;
      menuRef.current?.open(point);
    },
    close: () => menuRef.current?.close(),
  }), []);

  return (
    <>
      <SpecPointMenu handleRef={menuRef} spec={spec} act={act} onOpenChange={findPage} />
      <DeleteCollectionDialog
        open={deleteOpen}
        label={deleting?.label ?? ""}
        onOpenChange={setDeleteOpen}
        onConfirm={() => {
          if (deleting) onDelete(deleting.tag);
        }}
      />
    </>
  );
}

/** The question before a collection is deleted from its menu. */
export function DeleteCollectionDialog({
  open,
  label,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  label: string;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete collection?</AlertDialogTitle>
          {/* The fate of each thing the deletion touches (DESIGN_SYSTEM.md,
              «Что вернуть нельзя»): the page goes to the Trash, the
              connections are cleared from the elements for good. */}
          <AlertDialogDescription>
            The collection page goes to the Trash. Its elements stay, but their connection to &ldquo;{label}&rdquo; is removed and does not come back if you restore the page.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
