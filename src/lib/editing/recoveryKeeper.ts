// The copy of one session's text that did not reach its note (SPEC_EDITING.md,
// Л3.10): while the session's writes fail, stop or stand in a conflict, every
// change of the text replaces the session's copy in the app's data, so a
// crash leaves the last text whole; once the file holds the session's text,
// the copy goes. Keeps go one at a time: a keep asked while one is under way
// waits, and only the newest text of those waiting is written. A discard
// waits for the keep under way and drops a waiting one, whose text is an
// earlier state of what the file now holds.
//
// The keeper knows no command: the host gives it the keep and the discard.

/** How long a session's flush waits for its write before the text is kept
 *  anyway (Л3.10): the backend waits `EDIT_FLUSH_DEADLINE_MS` (3000 ms) for
 *  a page that closes or quits, and a write answers within 50 ms at p95
 *  (Л14.3); a second leaves the copy time to land before the deadline. */
export const EDIT_KEEP_WAIT_MS = 1000;

/** A keep: the text, the note and why the text is not in it. */
export interface KeepRequest<Reason> {
  slug: string;
  body: string;
  reason: Reason;
  /** The session's copy after its first keep. */
  copy: string | null;
}

export interface RecoveryKeeperHost<Reason> {
  /** Write the copy; answers its name. */
  keep(request: KeepRequest<Reason>): Promise<string>;
  /** The copy `copy` goes: its text is in the file. */
  discard(copy: string): Promise<void>;
  /** A keep or a discard failed: the log says so. */
  failed(what: "keep" | "discard", error: unknown): void;
}

export class RecoveryKeeper<Reason> {
  private copy: string | null = null;
  private waiting: Omit<KeepRequest<Reason>, "copy"> | null = null;
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly host: RecoveryKeeperHost<Reason>) {}

  /** Whether the session has a copy on disk once the work asked so far is
   *  done; read after `settled`. */
  get kept(): boolean {
    return this.copy !== null;
  }

  /** Keep `body`, the text of the note `slug`, for `reason`. */
  keep(slug: string, body: string, reason: Reason): Promise<void> {
    const queued = this.waiting !== null;
    this.waiting = { slug, body, reason };
    if (queued) return this.chain;
    this.chain = this.chain.then(async () => {
      const request = this.waiting;
      this.waiting = null;
      if (!request) return;
      try {
        this.copy = await this.host.keep({ ...request, copy: this.copy });
      } catch (error) {
        this.host.failed("keep", error);
      }
    });
    return this.chain;
  }

  /** The file holds the session's text: the copy goes. Nothing to do
   *  without one. */
  discard(): Promise<void> {
    this.waiting = null;
    this.chain = this.chain.then(async () => {
      const copy = this.copy;
      if (copy === null) return;
      try {
        await this.host.discard(copy);
        this.copy = null;
      } catch (error) {
        this.host.failed("discard", error);
      }
    });
    return this.chain;
  }

  /** Every keep and discard asked so far is done. */
  settled(): Promise<void> {
    return this.chain;
  }
}
