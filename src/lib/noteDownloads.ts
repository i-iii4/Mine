// A note whose contents are in iCloud, waited for in the open element
// (SPEC_EDITING.md, Л2.8, Л4.5; SPEC_CLOUD_STORAGE.md, Х30). Mine asked iCloud
// for the note and never reads it before it has arrived, since the text
// shown may not be the version in iCloud. Meanwhile the tab's notice says the
// note is downloading, in the quiet tone of a state, with the percent the
// system publishes (Х4); the system is asked once a second, and the notice
// goes when the note has arrived, or when the element it belongs to is closed.

import {
  dismissActionFailure,
  reportActionFailure,
  type ActionFailure,
  type ActionFailureKind,
} from "./actionFailures";
import { logFailure } from "./appLog";
import { CLOUD_DOWNLOADING_LABEL } from "./cloudContent";
import { noteDownloadProgress } from "./commands";

/** How often the system is asked about the note's download (Х9: once a
 *  second, like the open element's original). */
export const NOTE_DOWNLOAD_POLL_MS = 1000;

/** The log line of a question about the download that got no answer. */
export const NOTE_DOWNLOAD_LOG = "Could not ask about the note's download";

export interface NoteDownloadOptions {
  /** The notice the download takes: the action that met the note in iCloud. */
  kind: ActionFailureKind;
  slug: string;
  /** What the person gets when the note has arrived. */
  line: string;
  /** How long the notice waits before it shows: a note that arrives sooner
   *  says nothing (Х9, `CLOUD_BADGE_DELAY_MS`); `0` shows it at once. */
  delayMs: number;
  /** The note's contents are on this Mac, or the system cannot be asked:
   *  called once. The notice stays for the caller, whose next step replaces
   *  it or takes it away. */
  onArrived: () => void;
}

export interface NoteDownloadWatch {
  /** Whether the notice stands now. */
  readonly shown: boolean;
  /** The notice stands from now on, without waiting out its delay. */
  showNow(): void;
  /** No more questions; the notice stays. */
  stop(): void;
  /** No more questions, and the notice goes unless another took its place. */
  dismiss(): void;
}

/** The downloads the page waits for now, by note: one notice says a note
 *  is downloading, however many actions met it in iCloud. */
const waiting = new Map<string, NoteDownloadWatch>();

/** The download of the note `slug` the page already waits for, if any: an
 *  action that meets the note in iCloud then has that notice show at once
 *  instead of adding a second one (SPEC_EDITING.md, Л2.8). */
export function activeNoteDownload(slug: string): NoteDownloadWatch | null {
  return waiting.get(slug) ?? null;
}

/** Wait for the note `options.slug` to come down from iCloud. */
export function watchNoteDownload(options: NoteDownloadOptions): NoteDownloadWatch {
  const { kind, slug, line, delayMs, onArrived } = options;
  let stopped = false;
  let notice: ActionFailure | null = null;
  let percent: number | null = null;
  let delay: number | undefined;
  let poll: number | undefined;

  const show = () => {
    notice = { kind, title: CLOUD_DOWNLOADING_LABEL, messages: [line], download: { percent } };
    reportActionFailure(notice);
  };
  const stop = () => {
    stopped = true;
    window.clearTimeout(delay);
    window.clearTimeout(poll);
    if (waiting.get(slug) === watch) waiting.delete(slug);
  };
  const arrived = () => {
    stop();
    onArrived();
  };
  const ask = () => {
    noteDownloadProgress(slug).then(
      (answer) => {
        if (stopped) return;
        if (!answer.in_icloud) {
          arrived();
          return;
        }
        const next = answer.percent === null ? null : Math.round(answer.percent);
        if (next !== percent) {
          percent = next;
          if (notice) show();
        }
        poll = window.setTimeout(ask, NOTE_DOWNLOAD_POLL_MS);
      },
      (error: unknown) => {
        if (stopped) return;
        // No answer: the caller asks for the note itself and learns why.
        logFailure(NOTE_DOWNLOAD_LOG, error);
        arrived();
      },
    );
  };

  const watch: NoteDownloadWatch = {
    get shown() {
      return notice !== null;
    },
    showNow() {
      if (stopped || notice) return;
      window.clearTimeout(delay);
      show();
    },
    stop,
    dismiss() {
      stop();
      if (notice) dismissActionFailure(kind, notice);
    },
  };
  waiting.set(slug, watch);
  if (delayMs <= 0) show();
  else delay = window.setTimeout(show, delayMs);
  poll = window.setTimeout(ask, NOTE_DOWNLOAD_POLL_MS);
  return watch;
}
