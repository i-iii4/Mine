import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { Undo2 } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { setShortcutCaptureActive } from "@/lib/commands";
import { bindingsEqual, type CommandBinding } from "@/lib/commandBinding";
import {
  COMMAND_CONTEXT_TITLES,
  DEFAULT_COMMANDS,
  allCommands,
  getCommandOverrides,
  subscribeToCommands,
  type CommandContext,
  type ResolvedCommand,
} from "@/lib/commandRegistry";
import { persistCommandOverrides } from "@/lib/shortcutOverrides";
import { cn } from "@/lib/utils";
import { rejectionMessage, validateShortcut } from "@/lib/shortcutValidation";
import { SettingBox, SettingButton, SettingsGroup, SettingsPage, TEXT_INSET_CLASSES } from "./SettingsPage";
import { shortcutSetting } from "./settingsIndex";

const CONTEXT_ORDER: readonly CommandContext[] = ["global", "feed", "element", "selection", "sidebar"];

function bindingFromEvent(event: KeyboardEvent): CommandBinding | null {
  if (["Meta", "Shift", "Alt", "Control"].includes(event.key)) return null;
  // Physical keys where the layout or Shift changes `key`: ⇧⌘[ arrives as
  // "{" on a US layout and as a letter on others.
  const key = /^Key[A-Z]$/.test(event.code)
    ? event.code.slice(3).toLowerCase()
    : /^Digit[0-9]$/.test(event.code)
      ? event.code.slice(5)
      : event.code === "BracketLeft"
        ? "["
        : event.code === "BracketRight"
          ? "]"
          : /^[a-zA-Z]$/.test(event.key)
            ? event.key.toLowerCase()
            : event.key;
  return {
    key,
    meta: event.metaKey,
    shift: event.shiftKey,
    alt: event.altKey,
    ctrl: event.ctrlKey,
  };
}

/// A chord macOS owns: shown as a keystroke reference in the same slot as an
/// editable binding, with nothing to press (SPEC_TABS.md, В57).
function FixedShortcutRow({ command }: { command: ResolvedCommand }) {
  return (
    <SettingBox setting={shortcutSetting(command.id)} data-shortcut-row={command.id} data-shortcut-fixed="">
      <span className="min-w-0 flex-1 truncate">{command.name}</span>
      <div className="flex shrink-0 items-center gap-surface" data-shortcut-actions="">
        {command.combos.map((combo) => (
          <span
            key={combo}
            data-shortcut-reference=""
            className={cn(
              buttonVariants({ variant: "reference", size: "xs" }),
              "min-w-14 text-base",
            )}
          >
            {combo}
          </span>
        ))}
      </div>
    </SettingBox>
  );
}

export function ShortcutsPage() {
  const [commands, setCommands] = useState(allCommands);
  const [editing, setEditing] = useState<string | null>(null);
  const [arming, setArming] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const captureRef = useRef<HTMLButtonElement>(null);
  const pendingRef = useRef(false);
  const nativeCaptureRef = useRef(false);
  const armGenerationRef = useRef(0);

  useEffect(() => subscribeToCommands(() => setCommands(allCommands())), []);
  useEffect(() => { if (editing) captureRef.current?.focus(); }, [editing]);

  const releaseNativeCapture = useCallback(() => {
    if (!nativeCaptureRef.current) return;
    nativeCaptureRef.current = false;
    void setShortcutCaptureActive(false);
  }, []);

  const cancel = useCallback(() => {
    armGenerationRef.current += 1;
    releaseNativeCapture();
    setEditing(null);
    setArming(null);
    setError(null);
  }, [releaseNativeCapture]);

  useEffect(() => {
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
      armGenerationRef.current += 1;
      releaseNativeCapture();
    };
  }, [cancel, releaseNativeCapture]);

  const startEditing = async (commandId: string) => {
    setError(null);
    if (!isTauri() || nativeCaptureRef.current) {
      setEditing(commandId);
      return;
    }
    const generation = ++armGenerationRef.current;
    setArming(commandId);
    try {
      await setShortcutCaptureActive(true);
      if (generation !== armGenerationRef.current) {
        void setShortcutCaptureActive(false);
        return;
      }
      nativeCaptureRef.current = true;
      setEditing(commandId);
    } catch {
      if (generation === armGenerationRef.current) {
        setError({ id: commandId, message: "Could not start keyboard capture." });
      }
    } finally {
      if (generation === armGenerationRef.current) setArming(null);
    }
  };

  const save = async (commandId: string, binding: CommandBinding) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(commandId);
    try {
      const next = { ...getCommandOverrides() };
      const original = DEFAULT_COMMANDS.find((command) => command.id === commandId)?.binding;
      if (original && bindingsEqual(original, binding)) delete next[commandId];
      else next[commandId] = binding;
      await persistCommandOverrides(next);
      cancel();
    } catch {
      setError({ id: commandId, message: "Could not save. Try again." });
    } finally {
      pendingRef.current = false;
      setPending(null);
    }
  };

  const reset = async (commandId: string) => {
    if (pendingRef.current) return;
    const next = { ...getCommandOverrides() };
    delete next[commandId];
    pendingRef.current = true;
    setPending(commandId);
    try {
      await persistCommandOverrides(next);
      setError(null);
    } catch {
      setError({ id: commandId, message: "Could not restore default. Try again." });
    } finally {
      pendingRef.current = false;
      setPending(null);
    }
  };

  const resetAll = async () => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending("all");
    try {
      await persistCommandOverrides({});
      cancel();
    } catch {
      setError({ id: "all", message: "Could not restore defaults. Try again." });
    } finally {
      pendingRef.current = false;
      setPending(null);
    }
  };

  const anyRebound = commands.some((command) => command.rebound);
  // Structural keys are the interface's own language and stay out of the
  // list; chords macOS owns are listed so the user sees they are taken.
  const visibleCommands = commands.filter((command) => command.fixed !== "structural");

  const resetAllButton = anyRebound && (
    <SettingButton type="button" disabled={pending !== null} onClick={() => void resetAll()}>
      Reset all
    </SettingButton>
  );

  return (
    <SettingsPage title="Shortcuts" actions={resetAllButton}>
      {error?.id === "all" && <p className={cn(TEXT_INSET_CLASSES, "text-base text-destructive")} role="alert">{error.message}</p>}

      {CONTEXT_ORDER.map((context) => {
        const inContext = visibleCommands.filter((command) => command.context === context);
        // Commands the user can change come first; fixed ones close the group.
        const group = [
          ...inContext.filter((command) => !command.fixed),
          ...inContext.filter((command) => command.fixed),
        ];
        if (group.length === 0) return null;
        return (
          <SettingsGroup key={context} heading={COMMAND_CONTEXT_TITLES[context]} data-shortcuts-group={context}>
            {group.map((command) => {
              if (command.fixed) return <FixedShortcutRow key={command.id} command={command} />;
              const isEditing = editing === command.id;
              const rowError = error?.id === command.id ? error.message : null;
              return (
                <SettingBox key={command.id} setting={shortcutSetting(command.id)} data-shortcut-row={command.id}>
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{command.name}</div>
                    {rowError && (
                      <p id={`shortcut-error-${command.id}`} className="truncate text-destructive" role="alert" title={rowError} data-shortcut-error="">
                        {rowError}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-surface" data-shortcut-actions="">
                    {command.rebound && (
                      // A glyph with no plate: a plate here is a shortcut.
                      <Button
                        type="button"
                        variant="chrome"
                        size="chrome-icon"
                        disabled={pending !== null}
                        aria-label={`Reset shortcut for ${command.name}`}
                        tooltip="Reset"
                        onClick={() => void reset(command.id)}
                      >
                        <Undo2 />
                      </Button>
                    )}
                    <SettingButton
                      data-shortcut-trigger=""
                      ref={isEditing ? captureRef : undefined}
                      type="button"
                      aria-label={`${isEditing ? "Press new shortcut for" : "Change shortcut for"} ${command.name}. Current: ${command.combo}`}
                      aria-pressed={isEditing}
                      aria-busy={pending === command.id || arming === command.id}
                      aria-describedby={rowError ? `shortcut-error-${command.id}` : undefined}
                      className={cn("min-w-14", isEditing && "state-active")}
                      onClick={() => {
                        if (pendingRef.current || arming) return;
                        if (isEditing) cancel();
                        else if (editing) {
                          setEditing(command.id);
                          setError(null);
                        } else void startEditing(command.id);
                      }}
                      onBlur={(event) => {
                        const next = event.relatedTarget as HTMLElement | null;
                        if (next?.closest("[data-shortcut-trigger]")) return;
                        if (isEditing && !pendingRef.current) cancel();
                      }}
                      onKeyDownCapture={(event) => {
                        if (!isEditing) return;
                        if (event.key === "Tab") return;
                        event.preventDefault();
                        event.stopPropagation();
                        if (event.key === "Escape") {
                          cancel();
                          return;
                        }
                        if (pendingRef.current) return;
                        const binding = bindingFromEvent(event.nativeEvent);
                        if (!binding) return;
                        if (command.binding && bindingsEqual(command.binding, binding)) {
                          cancel();
                          return;
                        }
                        const rejection = validateShortcut(command.id, binding, allCommands());
                        if (rejection) {
                          setError({ id: command.id, message: rejectionMessage(rejection) });
                          return;
                        }
                        setError(null);
                        void save(command.id, binding);
                      }}
                    >
                      {arming === command.id ? "Preparing…" : pending === command.id ? "Saving…" : isEditing ? "Press keys" : command.combo}
                    </SettingButton>
                  </div>
                </SettingBox>
              );
            })}
          </SettingsGroup>
        );
      })}
    </SettingsPage>
  );
}
