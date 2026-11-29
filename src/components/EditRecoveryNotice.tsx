// The editor's text that did not reach its note (SPEC_EDITING.md, Л3.10,
// ЛВ2 (в)): Mine kept it in a copy in its data, and the space's lead tab says
// so when the space opens and when a session ends with a copy. Reveal in
// Finder shows the newest copy among the others. The cross closes the
// notice for these copies; they stay on disk, for Mine cannot know the
// person took the text. The words wait for the user's approval (ЛВ2).

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { NoticePanel } from "@/components/NoticePanel";
import { logFailure } from "@/lib/appLog";
import {
  dismissEditRecovery,
  EDIT_RECOVERY_CHANGED_EVENT,
  listEditRecovery,
} from "@/lib/editRecovery";
import { listenPage } from "@/lib/pageEvents";
import { revealInFinder } from "@/lib/systemActions";
import type { KeptEdits } from "@/types";

/** The log lines of the notice's quiet failures. */
export const EDIT_RECOVERY_LIST_LOG = "Could not list the copies of unsaved text";
export const EDIT_RECOVERY_DISMISS_LOG = "Could not close the notice of unsaved text";

export const EDIT_RECOVERY_TITLE = "Unsaved text kept";

/** The notice's line: which notes' edits did not reach their files. */
export function editRecoveryLine(notes: readonly string[]): string {
  const [only, ...rest] = notes;
  if (only !== undefined && rest.length === 0) {
    const name = only.split("/").pop() ?? only;
    return `Your edits to “${name}” did not reach the file. Mine kept a copy.`;
  }
  return `Your edits to ${notes.length} notes did not reach their files. Mine kept copies.`;
}

export function EditRecoveryNotice() {
  const [kept, setKept] = useState<readonly KeptEdits[]>([]);

  useEffect(() => {
    let current = true;
    const load = () => {
      listEditRecovery().then(
        (found) => {
          // An answer that is not a list names nothing.
          if (current) setKept(Array.isArray(found) ? found : []);
        },
        (error: unknown) => logFailure(EDIT_RECOVERY_LIST_LOG, error),
      );
    };
    load();
    // A session of the space ended with a copy (Л3.10).
    const stop = listenPage<null>(EDIT_RECOVERY_CHANGED_EVENT, load);
    return () => {
      current = false;
      void stop.then((unlisten) => unlisten(), (error: unknown) => logFailure(EDIT_RECOVERY_LIST_LOG, error));
    };
  }, []);

  const newest = kept[0];
  if (newest === undefined) return null;
  return (
    <EditRecoveryNoticePanel
      notes={kept.map((copy) => copy.note)}
      onReveal={() => revealInFinder(newest.path)}
      onClose={() => {
        setKept([]);
        void dismissEditRecovery(kept.map((copy) => copy.copy)).catch((error: unknown) => {
          logFailure(EDIT_RECOVERY_DISMISS_LOG, error);
        });
      }}
    />
  );
}

/** The notice itself, free of IPC, for the showcase of edge states. */
export function EditRecoveryNoticePanel({
  notes,
  onReveal,
  onClose,
}: {
  notes: readonly string[];
  onReveal: () => void;
  onClose: () => void;
}) {
  return (
    <div data-edit-recovery-notice="">
      <NoticePanel title={EDIT_RECOVERY_TITLE} onClose={onClose}>
        <p className="text-sm text-muted-foreground">{editRecoveryLine(notes)}</p>
        <div>
          <Button size="sm" onClick={onReveal}>
            Reveal in Finder
          </Button>
        </div>
      </NoticePanel>
    </div>
  );
}
