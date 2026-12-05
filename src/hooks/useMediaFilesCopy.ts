import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { copyMediaAssetToClipboard } from "@/lib/commands";
import { CLOUD_BADGE_DELAY_MS, CLOUD_DOWNLOADING_LABEL } from "@/lib/cloudContent";
import { mediaAssetErrorMessage } from "@/lib/mediaAssetErrors";
import type { MediaCopyNote } from "@/lib/openElementMenus";

/** The note that says the files could not be copied, at the size of the
 *  menu's largest state: the frame of the menu panel is counted with it. A
 *  note of the wait is one line too. */
export const COPY_LARGEST_NOTE: MediaCopyNote = { text: "Media file was not found.", tone: "error" };

/** The note under Copy Media while the copy waits for its files to come down
 *  from iCloud: the words of the strip on the picture, with the count when
 *  there is more than one file. */
export function copyWaitingNote(count: number): MediaCopyNote {
  return {
    text: count > 1 ? `Downloading ${count} files from iCloud` : CLOUD_DOWNLOADING_LABEL,
    tone: "waiting",
  };
}

/** A copy of files on its way: the opening of the menu it was last chosen
 *  in, and whether it has outlived the badge delay. */
interface MediaCopy {
  key: string;
  count: number;
  opening: number;
  waited: boolean;
  timer: number;
}

export interface MediaFilesCopy {
  /** What the copy chosen in the menu open now waits for, or why it failed. */
  note: MediaCopyNote | null;
  /** A copy has outlived the badge delay: it waits for iCloud. */
  waiting: boolean;
  /** Copy the files `mediaRefs` (paths from the space root) to the clipboard
   *  as one item each, as Finder copies files. */
  copy: (mediaRefs: readonly string[]) => void;
  /** The menu opened or closed: the note of a copy ends with the opening it
   *  was chosen in, so one that opens says nothing of the last copy. */
  turn: () => void;
}

/**
 * Copy Media of a menu (SPEC_MEDIA_ASSET_ACTIONS.md, «Copy Media»): the
 * media file's menu copies its one file, the element menu every media file of
 * the element. One way for both.
 *
 * A copy that succeeds calls `onDone`: the menu it was chosen in closes. One
 * that outlives the badge delay says under the row that it waits for iCloud,
 * and one that fails says why; the menu stays with the note. The same files
 * are copied once at a time: Copy Media chosen again while they are on their
 * way starts no second copy, it waits for the first.
 */
export function useMediaFilesCopy(onDone: () => void): MediaFilesCopy {
  const [note, setNote] = useState<MediaCopyNote | null>(null);
  const [waiting, setWaiting] = useState(false);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  // Each opening and each closing of the menu, counted: a copy speaks only
  // to the opening it was chosen in, while that opening lasts.
  const openingRef = useRef(0);
  const copyRef = useRef<MediaCopy | null>(null);

  useEffect(() => () => {
    const copy = copyRef.current;
    if (copy !== null) window.clearTimeout(copy.timer);
    copyRef.current = null;
  }, []);

  const copy = useCallback((mediaRefs: readonly string[]) => {
    if (mediaRefs.length === 0) return;
    const opening = openingRef.current;
    const key = mediaRefs.join("\n");
    const running = copyRef.current;
    if (running !== null && running.key === key) {
      // The files are on their way already: this menu waits for that copy.
      running.opening = opening;
      if (running.waited) setNote(copyWaitingNote(running.count));
      return;
    }
    if (running !== null) window.clearTimeout(running.timer);
    const started: MediaCopy = {
      key,
      count: mediaRefs.length,
      opening,
      waited: false,
      timer: window.setTimeout(() => {
        if (copyRef.current !== started) return;
        started.waited = true;
        setWaiting(true);
        if (started.opening === openingRef.current) setNote(copyWaitingNote(started.count));
      }, CLOUD_BADGE_DELAY_MS),
    };
    copyRef.current = started;
    setNote(null);
    // Whether this copy is still the running one, and the menu it was chosen
    // in still the one open; the copy is over either way.
    const settle = (): { current: boolean; shown: boolean } => {
      if (copyRef.current !== started) return { current: false, shown: false };
      window.clearTimeout(started.timer);
      copyRef.current = null;
      setWaiting(false);
      return { current: true, shown: started.opening === openingRef.current };
    };
    void copyMediaAssetToClipboard(mediaRefs).then(
      () => {
        const { current, shown } = settle();
        if (!current) return;
        setNote((shownNote) => (shownNote?.tone === "waiting" ? null : shownNote));
        if (shown) doneRef.current();
      },
      (error: unknown) => {
        const { current, shown } = settle();
        if (!current) return;
        setNote(shown ? { text: mediaAssetErrorMessage(error), tone: "error" } : null);
      },
    );
  }, []);

  const turn = useCallback(() => {
    // An opening ends as the menu closes: its note goes with it, and a copy
    // chosen in it says nothing more and closes nothing. The menu that opens
    // next is sent from a description that holds no note: in the menu panel
    // the opening's description goes before the owner hears the opening, so
    // a note cleared only then would stay in the panel.
    openingRef.current += 1;
    setNote(null);
  }, []);

  return useMemo(() => ({ note, waiting, copy, turn }), [note, waiting, copy, turn]);
}
