// The version and its updates, one row (SPEC_DISTRIBUTION.md, В2.5): every
// step is started by a press, and the page only shows what the updater says.

import { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { Progress } from "@/components/ui/progress";
import { checkForUpdates, downloadUpdate, getUpdateStatus, installUpdate, restorePreviousUpdate } from "@/lib/commands";
import type { UpdateStatus } from "@/types";
import { GroupNote, SettingBox, SettingButton, SettingsGroup } from "./SettingsPage";

function updateErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "kind" in error) {
    const value = error as { kind: string; detail?: string };
    if (value.kind === "busy") return "Another operation is still running. Try again when it finishes.";
    if (value.kind === "disabled") return "Updates are not configured for this build.";
    if (value.kind === "activation_unavailable") return "This build cannot safely install updates yet.";
    if (value.kind === "signature" || value.kind === "archive_changed") return "The update could not be verified. Nothing was installed.";
    return value.detail ?? "The update could not be completed. Try again.";
  }
  return typeof error === "string" ? error : "The update could not be completed. Try again.";
}

export function UpdatesGroup() {
  const [version, setVersion] = useState<string | null>(null);
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const running = useRef(false);
  const mounted = useRef(false);

  // An unanswered question leaves the name without a number.
  useEffect(() => {
    let current = true;
    void getVersion().then((value) => {
      if (current) setVersion(value);
    }).catch(() => undefined);
    return () => { current = false; };
  }, []);

  useEffect(() => {
    let current = true;
    let receivedEvent = false;
    mounted.current = true;
    const unlisten = listen<UpdateStatus>("update-status", (event) => {
      if (current) { receivedEvent = true; setStatus(event.payload); }
    }).catch(() => () => {});
    void getUpdateStatus().then((value) => {
      if (current && !receivedEvent) setStatus(value);
    }).catch((reason: unknown) => {
      if (current) setError(updateErrorMessage(reason));
    });
    return () => {
      current = false;
      mounted.current = false;
      void unlisten.then((stop) => stop()).catch(() => {});
    };
  }, []);

  async function run(label: string, operation: () => Promise<UpdateStatus>, isCheck = false) {
    if (running.current) return;
    running.current = true;
    setBusy(label);
    setError(null);
    try {
      const next = await operation();
      if (mounted.current) {
        setStatus(next);
        if (isCheck) setChecked(true);
      }
    } catch (reason) {
      if (mounted.current) setError(updateErrorMessage(reason));
    } finally {
      running.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  const disabled = status?.stage === "disabled";
  const activating = status?.stage === "installing" || status?.stage === "restarting";
  const working = activating || status?.stage === "checking" || status?.stage === "downloading";
  const message = disabled ? "Updates are not configured for this build."
    : status?.stage === "downloading" ? "Downloading the update. You can keep using Mine."
    : status?.stage === "installing" ? "Preparing a safe restart."
    : status?.stage === "restarting" ? "Restarting Mine to finish the update."
    : status?.stage === "activated" ? `Version ${status.version} is installed.`
    : status?.stage === "rolled_back" ? "The previous version was restored."
    : status?.stage === "recovery_required" ? "The update needs recovery. The previous version has been retained."
    : status?.stage === "verified" ? `Version ${status.version} is downloaded and verified.`
    : status?.stage === "available" ? `Version ${status.version} is available.`
    : checked && status?.stage === "idle" ? "Up to date"
    // The button says the rest.
    : status ? null : "Reading update status…";
  const failure = error ?? (status?.error ? updateErrorMessage(status.error) : null);

  return (
    <SettingsGroup heading="Updates" data-settings-updates="">
      {/* The row grows for the updater's words; buttons that do not fit beside
          them stand under them. */}
      <SettingBox setting="version" className="flex-wrap justify-end gap-y-2 py-2 after:hidden">
        <div className="min-w-0 flex-[1_1_9rem]">
          <p>{version === null ? "Mine" : `Mine ${version}`}</p>
          {message && <p className="text-muted-foreground" data-update-message="">{message}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-surface">
          {status?.stage === "recovery_required" && (
            <SettingButton disabled={busy !== null} onClick={() => void run("Preparing recovery…", restorePreviousUpdate)}>
              {busy === "Preparing recovery…" ? busy : "Restore previous version"}
            </SettingButton>
          )}
          {status?.stage === "available" && (
            <SettingButton disabled={busy !== null} onClick={() => void run("Downloading…", downloadUpdate)}>
              {busy === "Downloading…" ? busy : "Download update"}
            </SettingButton>
          )}
          {status?.stage === "verified" && status.activation_available && (
            <SettingButton disabled={busy !== null} onClick={() => void run("Preparing restart…", installUpdate)}>
              {busy === "Preparing restart…" ? busy : "Restart and install"}
            </SettingButton>
          )}
          {/* A failed update is settled first. */}
          {status?.stage !== "recovery_required" && (
            <SettingButton disabled={busy !== null || !status || disabled || working}
              onClick={() => void run("Checking…", checkForUpdates, true)}>
              {busy === "Checking…" ? busy : "Check for updates"}
            </SettingButton>
          )}
        </div>
      </SettingBox>
      {status?.stage === "downloading" && (
        <div className="mx-2 pb-3">
          <Progress aria-label="Update download"
            value={status.total_bytes ? Math.min(100, (status.downloaded_bytes / status.total_bytes) * 100) : null} />
        </div>
      )}
      {status?.notes && <p className="mx-2 whitespace-pre-wrap pb-3 text-base text-muted-foreground">{status.notes}</p>}
      {status?.stage === "verified" && !status.activation_available && (
        <p className="mx-2 pb-3 text-base text-muted-foreground">Installation is unavailable in this build. Your current version has not changed.</p>
      )}
      {failure && <GroupNote error>{failure}</GroupNote>}
      {busy && <span role="status" className="sr-only">{busy}</span>}
    </SettingsGroup>
  );
}
