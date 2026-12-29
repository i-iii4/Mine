// The media files of a space that no element and no canvas uses: chosen by
// one, by a few or all at once, made into elements or sent to the Trash.
// With none, there is no group. The list is read when the page opens, when
// the window comes back to the front and after each action.

import { useCallback, useEffect, useRef, useState } from "react";
import { MissingAwareImage } from "@/components/MissingAwareImage";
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
import { Checkbox } from "@/components/ui/checkbox";
import { mediaUrl } from "@/lib/assets";
import { deleteOrphanMedia, listOrphanMedia, promoteOrphanMedia } from "@/lib/commands";
import { errorMessage } from "@/lib/errorMessage";
import { formatBytes } from "@/lib/formatBytes";
import type { OrphanMedia } from "@/types";
import { useFoundSetting } from "./foundSetting";
import { ROW_LINE_CLASSES, GroupNote, SettingButton, SettingsGroup } from "./SettingsPage";
import { SETTINGS } from "./settingsIndex";

// Mirrors preview_plan::IMAGE_EXTS: what the asset protocol can render as an
// <img>. Everything else keeps the empty slot.
const IMAGE_EXTS = new Set([
  "jpg", "jpeg", "png", "gif", "webp", "bmp", "tiff", "tif", "heic", "heif", "avif",
]);

function isImage(name: string): boolean {
  const dot = name.lastIndexOf(".");
  return dot >= 0 && IMAGE_EXTS.has(name.slice(dot + 1).toLowerCase());
}

const SETTING = "unusedMedia";

type BatchAction = "convert" | "delete";

/** An empty box stands on the ground a field stands on: a place to fill. */
const CHECKBOX_CLASSES = "bg-background dark:bg-background";

export function UnusedMediaGroup({
  vaultId,
  folder,
  onChanged,
}: {
  vaultId: string;
  /** The space's folder, which the files' paths start from. */
  folder: string;
  /** The files or the elements of the space changed. */
  onChanged: () => void;
}) {
  const [files, setFiles] = useState<readonly OrphanMedia[]>([]);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [working, setWorking] = useState<BatchAction | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [read, setRead] = useState(false);
  // The search led here: the group stays for the page's life, or the press
  // that puts the light out would pull the buttons below from under itself.
  const { found } = useFoundSetting(SETTING);
  const [asked, setAsked] = useState(found);
  if (found && !asked) setAsked(true);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const request = ++latest.current;
    try {
      const { orphans } = await listOrphanMedia(vaultId);
      if (request !== latest.current) return;
      const names = new Set(orphans.map((file) => file.file_name));
      setFiles(orphans);
      setSelected((previous) => new Set([...previous].filter((name) => names.has(name))));
      setReadError(null);
      setRead(true);
    } catch (reason) {
      if (request === latest.current) setReadError(errorMessage(reason));
    }
  }, [vaultId]);

  useEffect(() => {
    void reload();
    const comeBack = () => void reload();
    window.addEventListener("focus", comeBack);
    return () => window.removeEventListener("focus", comeBack);
  }, [reload]);

  const run = async (action: BatchAction) => {
    const names = [...selected];
    setWorking(action);
    setSummary(null);
    setActionError(null);
    try {
      if (action === "convert") {
        const { created, skipped } = await promoteOrphanMedia(vaultId, names);
        setSummary(`Converted ${created.length}, skipped ${skipped.length}`);
      } else {
        const { deleted, skipped } = await deleteOrphanMedia(vaultId, names);
        setSummary(`Deleted ${deleted.length}, skipped ${skipped.length}`);
      }
    } catch (reason) {
      setActionError(errorMessage(reason));
    } finally {
      // An action that failed may have done a part of its files.
      await reload();
      onChanged();
      setWorking(null);
    }
  };

  const error = actionError ?? readError;
  // With none there is no group, unless the search led here: it says so then.
  if (files.length === 0 && error === null && !(asked && read)) return null;

  const allSelected = files.length > 0 && selected.size === files.length;
  const idle = working === null && selected.size > 0;

  const toggle = (name: string) => {
    const next = new Set(selected);
    if (!next.delete(name)) next.add(name);
    setSelected(next);
  };

  return (
    <SettingsGroup
      heading={SETTINGS[SETTING].label}
      setting={SETTING}
      note={files.length > 0 ? files.length : undefined}
      data-unused-media=""
    >
      {files.length > 0 && (
        <>
          {/* Its own scroll past eight rows: the buttons stay in reach under
              a list of hundreds. The line of a row that ends the box and the
              line over the buttons are one. */}
          <ul className="-mb-px max-h-[320px] overflow-y-auto">
            {files.map((file) => (
              <li key={file.file_name} className={ROW_LINE_CLASSES}>
                <label className="flex h-element-row items-center gap-s2 px-2 text-base">
                  <Checkbox
                    aria-label={`Select ${file.file_name}`}
                    checked={selected.has(file.file_name)}
                    onCheckedChange={() => toggle(file.file_name)}
                    className={CHECKBOX_CLASSES}
                  />
                  {/* A file that will not load leaves the slot empty (Е6.8). */}
                  <span className="size-element-thumb shrink-0 bg-component-fill">
                    {isImage(file.file_name) && (
                      <MissingAwareImage
                        src={mediaUrl(folder, file.file_name)}
                        loading="lazy"
                        className="size-full object-cover"
                      />
                    )}
                  </span>
                  <span className="min-w-0 flex-1 truncate" title={file.file_name}>{file.file_name}</span>
                  <span className="shrink-0 text-muted-foreground">{formatBytes(file.size_bytes)}</span>
                </label>
              </li>
            ))}
          </ul>
          <div className="mx-2 flex min-h-10 items-center justify-between gap-s3 border-t border-border text-base">
            <label className="flex min-w-0 items-center gap-s2">
              <Checkbox
                aria-label="Select all unused media"
                checked={allSelected ? true : selected.size > 0 ? "indeterminate" : false}
                onCheckedChange={() => setSelected(allSelected ? new Set() : new Set(files.map((file) => file.file_name)))}
                className={CHECKBOX_CLASSES}
              />
              <span className="truncate">{selected.size > 0 ? `${selected.size} selected` : "Select all"}</span>
            </label>
            <div className="flex shrink-0 items-center gap-surface">
              <SettingButton disabled={!idle} onClick={() => void run("convert")}>
                {working === "convert" ? "Working…" : "Convert to elements"}
              </SettingButton>
              <SettingButton variant="destructive" disabled={!idle} onClick={() => setConfirming(true)}>
                {working === "delete" ? "Working…" : "Delete"}
              </SettingButton>
            </div>
          </div>
        </>
      )}
      {files.length === 0 && !summary && error === null && <GroupNote>None</GroupNote>}
      {summary && <GroupNote>{summary}</GroupNote>}
      {error && <GroupNote error>{error}</GroupNote>}

      <DeleteUnusedMediaDialog
        open={confirming}
        count={selected.size}
        onOpenChange={setConfirming}
        onConfirm={() => {
          setConfirming(false);
          void run("delete");
        }}
      />
    </SettingsGroup>
  );
}

/** The question before the chosen files go to the Trash. */
export function DeleteUnusedMediaDialog({
  open,
  count,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  count: number;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Delete {count} {count === 1 ? "file" : "files"}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {count === 1 ? "The file goes to the Trash." : "The files go to the Trash."}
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
