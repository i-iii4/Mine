// The commands of the copies of the editor's text that did not reach its
// note (SPEC_EDITING.md, Л3.10; `commands/edit_recovery.rs`). Their own
// module beside `commands.ts`: the pages' tests replace `commands.ts` with
// the commands they use, and the editor and the app's notices reach these
// in every test that renders them.

import { invoke } from "@tauri-apps/api/core";
import type { KeepUnsavedEditsParams, KeptEdits } from "@/types";

/** The tabs of a space hear it when a session ended with a copy (Л3.10). */
export const EDIT_RECOVERY_CHANGED_EVENT = "edit-recovery-changed";

/** Keep the editor's text of a note in a copy; answers the copy's name. */
export const keepUnsavedEdits = (params: KeepUnsavedEditsParams) =>
  invoke<string>("keep_unsaved_edits", { params });

/** The session's text is in its note: its copy `copy` goes. */
export const discardUnsavedEdits = (slug: string, copy: string) =>
  invoke<void>("discard_unsaved_edits", { slug, copy });

/** The copies of this tab's space the notice names, newest first. */
export const listEditRecovery = () => invoke<KeptEdits[]>("list_edit_recovery");

/** The notice naming `copies` was closed: it does not name them again. */
export const dismissEditRecovery = (copies: string[]) =>
  invoke<void>("dismiss_edit_recovery", { copies });
