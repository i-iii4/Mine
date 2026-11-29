// The log lines of a session's troubles (SPEC_EDITING.md, Л3.10): a conflict
// (Л4.3), the note deleted while it was edited (Л4.9) and a failed write
// (Л3.8), so Mine's log tells how often each happens. A line names the
// note's path in the space and the reason, never the note's text. A write
// retried for the same reason while it keeps failing writes no new line:
// one line per failure, not one every `EDIT_SAVE_RETRY_MS`.

import { logWarning } from "@/lib/appLog";
import type { NoteSaveError } from "@/types";

/** The note's path in its space. */
export function notePathInSpace(slug: string): string {
  return `${slug}.md`;
}

/** What made the conflict, as the log says it. */
function conflictCause(kind: NoteSaveError["kind"]): string {
  return kind === "stale_body" ? "the file is not the text the edits were made from" : "the file changed on disk";
}

export function noteConflictLogLine(slug: string, kind: NoteSaveError["kind"]): string {
  return `Note edit conflict in ${notePathInSpace(slug)}: ${conflictCause(kind)}`;
}

export function noteGoneLogLine(slug: string): string {
  return `Note deleted during editing: ${notePathInSpace(slug)}`;
}

export function noteSaveFailedLogLine(slug: string, kind: NoteSaveError["kind"]): string {
  return `Could not save ${notePathInSpace(slug)}: ${kind}`;
}

/** The trouble log of one session. */
export interface NoteEditTroubleLog {
  conflict(slug: string, kind: NoteSaveError["kind"]): void;
  gone(slug: string): void;
  failed(slug: string, kind: NoteSaveError["kind"]): void;
  /** A write went through: the next failure is a new one. */
  recovered(): void;
}

export function noteEditTroubleLog(write: (line: string) => void = logWarning): NoteEditTroubleLog {
  let failing: NoteSaveError["kind"] | null = null;
  return {
    conflict(slug, kind) {
      failing = null;
      write(noteConflictLogLine(slug, kind));
    },
    gone(slug) {
      failing = null;
      write(noteGoneLogLine(slug));
    },
    failed(slug, kind) {
      if (failing === kind) return;
      failing = kind;
      write(noteSaveFailedLogLine(slug, kind));
    },
    recovered() {
      failing = null;
    },
  };
}
