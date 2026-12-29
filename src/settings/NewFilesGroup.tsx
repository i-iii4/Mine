// Where new files go inside a space open in a tab (SPEC_TABS.md, В71): a
// folder is chosen in the system's own window, never typed.
//
// Reading a space is always recursive and independent of this: an element's
// identity is its path, wherever it sits. These three folders govern writes
// only. Pointing all three at the root keeps a space flat, which is exactly
// how every space behaved before this contract. See SPEC_VAULT_LIFECYCLE.md
// П1–П4.

import { useCallback, useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { getVaultWriteLayout, setVaultWriteLayout } from "@/lib/commands";
import { errorMessage } from "@/lib/errorMessage";
import type { VaultWriteLayoutDto } from "@/types";
import { GroupNote, SettingsGroup } from "./SettingsPage";
import { SETTINGS } from "./settingsIndex";
import { FolderRow } from "./ValueControls";

const FOLDERS: readonly { key: keyof VaultWriteLayoutDto; label: string }[] = [
  { key: "elements", label: "Elements" },
  { key: "media", label: "Media" },
  { key: "collections", label: "Collections" },
];

const parts = (path: string) => path.split("/").filter(Boolean);

/** `chosen` as the space's layout writes it, from the space's folder; empty
 *  for that folder itself, null for a folder that is not in it. */
export function folderInSpace(space: string, chosen: string): string | null {
  const root = parts(space);
  const path = parts(chosen);
  // One name may come composed from one source and decomposed from the other.
  const inside = root.every((name, i) => name.normalize("NFC") === path[i]?.normalize("NFC"));
  return inside ? path.slice(root.length).join("/") : null;
}

export function NewFilesGroup({ vaultId, folder: space }: { vaultId: string; folder: string }) {
  const [layout, setLayout] = useState<VaultWriteLayoutDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setLayout(await getVaultWriteLayout(vaultId));
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }, [vaultId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const choose = async (key: keyof VaultWriteLayoutDto, saved: VaultWriteLayoutDto) => {
    setBusy(true);
    setError(null);
    try {
      const chosen = await open({
        directory: true,
        multiple: false,
        canCreateDirectories: true,
        // Among its neighbours, not inside it.
        defaultPath: [space, ...parts(saved[key]).slice(0, -1)].join("/"),
      });
      if (!chosen) return;
      const folder = folderInSpace(space, chosen);
      if (folder === null) setError("Choose a folder inside this space");
      else if (folder !== saved[key]) setLayout(await setVaultWriteLayout({ ...saved, [key]: folder }, vaultId));
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  if (layout === null && error === null) return null;
  return (
    <SettingsGroup heading={SETTINGS.newFiles.label} setting="newFiles" data-new-files="">
      {layout && FOLDERS.map(({ key, label }) => (
        <FolderRow
          key={key}
          label={label}
          folder={layout[key] || "Space root"}
          disabled={busy}
          onPress={() => void choose(key, layout)}
        />
      ))}
      {error && <GroupNote error>{error}</GroupNote>}
    </SettingsGroup>
  );
}
