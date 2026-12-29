// The page of one space: where it lies, by a name that is changed here, what
// it holds, where its new files go and what lies in it unused. The last needs the space's index, which only a space open in a
// tab has (SPEC_TABS.md, В71): without a tab its group says so.

import { useCallback, useEffect, useRef, useState } from "react";
import { RemoveSpaceDialog } from "@/components/RemoveSpaceDialog";
import { NAME_REFUSED_SHAKE_MS, useNameEdit } from "@/hooks/useNameEdit";
import { nameRefusal, spaceFolder, spaceStats } from "@/lib/commands";
import { errorMessage } from "@/lib/errorMessage";
import { formatBytes } from "@/lib/formatBytes";
import { cn } from "@/lib/utils";
import type { SpaceEntry, SpaceStats } from "@/types";
import { useFoundSetting } from "./foundSetting";
import { NewFilesGroup } from "./NewFilesGroup";
import { GroupNote, FactRow, SettingButton, SettingRow, SettingsGroup, SettingsPage, TEXT_INSET_CLASSES } from "./SettingsPage";
import { SETTINGS } from "./settingsIndex";
import { UnusedMediaGroup } from "./UnusedMediaGroup";

/** The space's folder in the Finder's words; the path itself when they cannot
 *  be had, nothing until the answer. */
function useFinderPath(path: string): string {
  const [shown, setShown] = useState({ path, words: "" });
  useEffect(() => {
    let current = true;
    const show = (words: string) => { if (current) setShown({ path, words }); };
    void spaceFolder(path).then(show, () => show(path));
    return () => { current = false; };
  }, [path]);
  // A renamed folder is not told by its old name meanwhile.
  return shown.path === path ? shown.words : "";
}

type Stats = SpaceStats | "pending" | "error";

/** What the space holds. A slow volume keeps only these rows waiting; counted
 *  again, the last numbers stand until the new ones come. */
function useSpaceStats(path: string, available: boolean): { stats: Stats; recount: () => void } {
  const [stats, setStats] = useState<Stats>("pending");
  const latest = useRef(0);
  const recount = useCallback(() => {
    if (!available) return;
    const asked = ++latest.current;
    void spaceStats(path).then(
      (counted) => { if (asked === latest.current) setStats(counted); },
      () => { if (asked === latest.current) setStats("error"); },
    );
  }, [available, path]);
  useEffect(recount, [recount]);
  return { stats, recount };
}

/** A path in one line. Too long, it is cut before the space's own folder: its
 *  beginning says where, its end which. */
function FolderPath({ path, words }: { path: string; words: string }) {
  const end = words.lastIndexOf("/");
  return (
    <span className="flex min-w-0 justify-end whitespace-pre" title={path}>
      {end > 0 && <span className="min-w-0 truncate">{words.slice(0, end)}</span>}
      <span className="max-w-[75%] shrink-0 truncate">{words.slice(Math.max(end, 0))}</span>
    </span>
  );
}

/** Where the space lies. Its own folder, the last in the path, is renamed
 *  here, as every name in Mine is, in place: the field takes the path's place
 *  and holds the name where the name stood. */
function FolderSetting({
  space: { path, name, vault_id: vaultId, available },
  onRename,
}: {
  space: SpaceEntry;
  onRename: (vaultId: string, name: string) => Promise<void>;
}) {
  const words = useFinderPath(path);
  const [editing, setEditing] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const edit = useNameEdit({
    current: name,
    save: async (typed) => { if (vaultId !== null) await onRename(vaultId, typed); },
    reasonOf: (error) => nameRefusal(error) ?? errorMessage(error),
    end: () => setEditing(false),
  });

  useEffect(() => {
    if (!editing) return;
    field.current?.focus();
    field.current?.setSelectionRange(name.length, name.length);
  }, [editing]);

  return (
    <>
      <SettingRow setting="folder">
        <div className="flex min-w-0 flex-1 items-center justify-end gap-s3">
          {editing ? (
            <input
              ref={field}
              type="text"
              aria-label="Folder name"
              aria-invalid={edit.notice !== null}
              defaultValue={name}
              readOnly={edit.refused}
              spellCheck={false}
              autoComplete="off"
              className="state-active field-sizing-content -mr-2 h-6 min-w-0 max-w-full rounded-1 border-0 bg-transparent px-2 text-base leading-6 text-foreground outline-none"
              data-name-refused={edit.refused ? "" : undefined}
              style={{ animationDuration: `${NAME_REFUSED_SHAKE_MS}ms` }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                if (event.key === "Enter") edit.submit(event.currentTarget.value);
                else edit.cancel();
              }}
              onChange={(event) => edit.change(event.currentTarget.value)}
              onBlur={(event) => edit.leave(event.currentTarget.value)}
            />
          ) : (
            <span className="min-w-0 text-muted-foreground"><FolderPath path={path} words={words} /></span>
          )}
          {/* A listed folder the app has not read yet has no identity to be
              renamed by. */}
          {available && vaultId !== null && (
            <SettingButton
              disabled={editing}
              onClick={() => {
                edit.begin(name);
                setEditing(true);
              }}
            >
              Rename…
            </SettingButton>
          )}
        </div>
      </SettingRow>
      {edit.notice !== null && <GroupNote error>{edit.notice}</GroupNote>}
    </>
  );
}

/** What the space holds, in a line: "…" while it is counted, "—" when it could
 *  not be. The elements are known for a space whose index is there. */
export function contentsLine(stats: Stats): string {
  if (stats === "pending") return "…";
  if (stats === "error") return "—";
  const { element_count: elements, media_count: media, total_bytes: bytes } = stats;
  return [
    elements === null ? null : `${elements} ${elements === 1 ? "element" : "elements"}`,
    `${media} media ${media === 1 ? "file" : "files"}`,
    formatBytes(bytes),
  ].filter((part) => part !== null).join(" · ");
}

export function SpacePage({
  space,
  isOpen,
  onRename,
  onRemove,
}: {
  space: SpaceEntry;
  /** Some tab shows this space. */
  isOpen: boolean;
  /** Give the space's folder another name; rejects when it is refused. */
  onRename: (vaultId: string, name: string) => Promise<void>;
  onRemove: (path: string) => void;
}) {
  const { vault_id: vaultId, path, name, available } = space;
  const { stats, recount } = useSpaceStats(path, available);
  const [removing, setRemoving] = useState(false);
  const { ref: removeRow, found: removeFound } = useFoundSetting<HTMLDivElement>("removeSpace");

  return (
    <SettingsPage title={name}>
      <SettingsGroup heading="Storage" data-space-group="">
        <FolderSetting space={space} onRename={onRename} />
        {available ? <FactRow setting="contents">{contentsLine(stats)}</FactRow> : (
          <GroupNote>Folder unavailable: renamed, moved or on a disconnected drive</GroupNote>
        )}
      </SettingsGroup>

      {/* A listed folder the app has not read yet has no identity to ask by. */}
      {available && vaultId !== null && <NewFilesGroup vaultId={vaultId} folder={path} />}
      {available && (isOpen && vaultId !== null ? (
        <UnusedMediaGroup vaultId={vaultId} folder={path} onChanged={recount} />
      ) : (
        <SettingsGroup heading={SETTINGS.unusedMedia.label} setting="unusedMedia">
          <GroupNote>Open this space to see its unused files</GroupNote>
        </SettingsGroup>
      ))}

      {/* A broken link, not a loss: the folder stays (DESIGN_SYSTEM.md, «Два
          уровня опасных действий»). In no box: it acts on the space. */}
      <div
        ref={removeRow}
        className={cn(TEXT_INSET_CLASSES, "flex h-10 items-center justify-end rounded-1", removeFound && "state-active")}
      >
        <SettingButton className="text-detach" onClick={() => setRemoving(true)}>{SETTINGS.removeSpace.label}</SettingButton>
      </div>

      <RemoveSpaceDialog
        path={removing ? path : null}
        onCancel={() => setRemoving(false)}
        onConfirm={(confirmed) => {
          setRemoving(false);
          onRemove(confirmed);
        }}
      />
    </SettingsPage>
  );
}
