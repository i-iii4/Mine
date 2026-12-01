import { MissingAwareImage } from "./MissingAwareImage";
import { useEffect, useMemo, useRef, useState } from "react";
import { listenPage } from "@/lib/pageEvents";
import { replaySourceVideoContextMenu, trackSourceVideoFrame } from "@/lib/sourceVideoPointer";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { MODAL_ERROR_CLASS } from "@/components/ui/modal-window";
import { Progress } from "@/components/ui/progress";
import { COPY_LINK_FAILED_TITLE, copyTextToClipboard } from "@/lib/clipboard";
import { sourceVideoMenuItemId, sourceVideoSpec } from "@/lib/openElementMenus";
import { openLinkInBrowser } from "@/lib/systemActions";
import {
  cancelSourceVideoDownload,
  sourceVideoDownloadStatus,
  startSourceVideoDownload,
  youtubePlayerUrl,
  type SourceVideoDownloadState,
} from "@/lib/commands";
import type { YoutubeSource } from "@/lib/youtubeSource";
import type { MenuAction, MenuAnswer } from "@/types";
import { SpecPointMenu, type SpecPointMenuHandle } from "./SpecPointMenu";

/** What marks the source video menu on the page. */
const SOURCE_VIDEO_MENU_SURFACE = { "data-source-video-menu": "" } as const;

/** Emitted by the shell when a right click lands inside an embedded frame. */
export const SOURCE_VIDEO_CONTEXT_MENU_EVENT = "source-video-context-menu";
/** Emitted by the shell as a Download Media job moves on. */
export const SOURCE_VIDEO_DOWNLOAD_EVENT = "source-video-download";

type PlayerPage =
  | { status: "pending" }
  | { status: "ready"; url: string }
  | { status: "failed" };

function openSource(url: string) {
  openLinkInBrowser(url);
}

function isRunning(download: SourceVideoDownloadState | null) {
  return download?.state === "preparing" || download?.state === "downloading" || download?.state === "finishing";
}

/** What the shell remembers that the row under the player still has to say on
 *  mount: a download in progress, or why the last one failed. Its event may
 *  have fired while no element was open (SPEC_AUDIT_FIXES.md, Г4.4). A finished
 *  download is already in the element the reopen reads, and a cancel says
 *  nothing. */
function restoredDownload(status: SourceVideoDownloadState | null) {
  return isRunning(status) || status?.state === "failed" ? status : null;
}

/** The player loads as soon as the element opens and waits for the user to start it.
 *  It lives in a local page, not in this document: YouTube needs a referrer
 *  that the interface origin cannot send (player error 153).
 *  A right click on it opens the source video menu at the pointer, like any
 *  menu a right click opens in Mine, in the menu panel or on the page
 *  (SPEC_MENU_WINDOW.md, В4): on the poster the page sees the click itself;
 *  inside the player frame the shell reports the point, and it is replayed
 *  here as a `contextmenu` event at that point. The shell knows the click is
 *  in the frame by the pointer being over it, as the page reports.
 *  Download Media runs in the shell; this surface shows its progress and, once
 *  the file is in the space, asks the element to reload so the local video takes
 *  over. See SPEC_MEDIA_ASSET_ACTIONS.md «Меню видео источника».
 *  The same player stands over the text for the video of the element's `url`
 *  and in the text at a video's own line (SPEC_NOTE_BODY_CONTENT.md, МТ11.3).
 *  Download Media and Delete Embed know only the element, whose video they
 *  take from its `url`: the player of any other video of the text
 *  (`elementSource` false) offers neither and follows no download. */
export function YoutubeSourcePlayer({ slug, source, poster, title, placement = "lead", elementSource = true, onDelete, onDownloaded }: {
  slug: string;
  source: YoutubeSource;
  poster: string | null;
  title: string;
  /** `lead`: over the text, with the space under it its own. `body`: at its
   *  line in the text, whose media rows keep the space round it. */
  placement?: "lead" | "body";
  /** The video is the one the element's `url` names. */
  elementSource?: boolean;
  onDelete: () => Promise<void>;
  onDownloaded: () => Promise<void>;
}) {
  const [page, setPage] = useState<PlayerPage>({ status: "pending" });
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [download, setDownload] = useState<SourceVideoDownloadState | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<SpecPointMenuHandle>(null);
  const downloadedRef = useRef(onDownloaded);
  downloadedRef.current = onDownloaded;

  useEffect(() => {
    let current = true;
    setPage({ status: "pending" });
    youtubePlayerUrl(source.sourceUrl).then(
      (url) => { if (current) setPage({ status: "ready", url }); },
      (error: unknown) => {
        console.error("Could not prepare the video player:", error);
        if (current) setPage({ status: "failed" });
      },
    );
    return () => { current = false; };
  }, [source.sourceUrl]);

  // The shell knows a right click inside the player frame by the pointer
  // being over it, as WebKit tells the page (src/lib/sourceVideoPointer.ts).
  const frameRef = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const frame = frameRef.current;
    return frame ? trackSourceVideoFrame(frame) : undefined;
  }, [page.status]);

  useEffect(() => {
    let cancelled = false;
    const unlisten = listenPage<{ x: number; y: number }>(SOURCE_VIDEO_CONTEXT_MENU_EVENT, (event) => {
      const surface = surfaceRef.current;
      if (cancelled || !surface) return;
      const { x, y } = event.payload;
      const rect = surface.getBoundingClientRect();
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return;
      replaySourceVideoContextMenu(surface, x, y);
    });
    return () => {
      cancelled = true;
      void unlisten.then((stop) => stop());
    };
  }, []);

  // A download keeps running when the element closes; reopening it shows where it
  // is, or why it failed.
  useEffect(() => {
    setDownload(null);
    // The shell keeps a download by its element: it is the download of the
    // video of the element's `url`, and of no other video of the text.
    if (!elementSource) return undefined;
    let cancelled = false;
    // An event that lands before the stored state answers is newer than it.
    let eventSeen = false;
    sourceVideoDownloadStatus(slug).then(
      (status) => { if (!cancelled && !eventSeen) setDownload(restoredDownload(status)); },
      (error: unknown) => console.error("Could not read the download state:", error),
    );
    const unlisten = listenPage<SourceVideoDownloadState & { slug: string }>(SOURCE_VIDEO_DOWNLOAD_EVENT, (event) => {
      if (cancelled || event.payload.slug !== slug) return;
      eventSeen = true;
      const { slug: _slug, ...state } = event.payload;
      setDownload(state);
      if (state.state === "done") {
        void downloadedRef.current().catch((error) => console.error("Could not reload the element:", error));
      }
    });
    return () => {
      cancelled = true;
      void unlisten.then((stop) => stop());
    };
  }, [elementSource, slug]);

  const running = isRunning(download);
  const startDownload = () => {
    setDownload({ state: "preparing" });
    startSourceVideoDownload(slug, source.sourceUrl).catch((error: unknown) => {
      setDownload({ state: "failed", message: error instanceof Error ? error.message : String(error) });
    });
  };

  // The video's menu, as data (src/lib/openElementMenus.ts): Download Media
  // cannot be chosen while a download runs, and a menu open meanwhile
  // follows it.
  const menuSpec = useMemo(() => sourceVideoSpec({ downloading: running, elementSource }), [elementSource, running]);
  const actOnMenu = async (action: MenuAction): Promise<MenuAnswer> => {
    if (action.kind !== "run") return { kind: "done" };
    switch (sourceVideoMenuItemId(action.id)) {
      case "open-original":
        openSource(source.sourceUrl);
        break;
      case "copy-link":
        copyTextToClipboard(source.sourceUrl, COPY_LINK_FAILED_TITLE);
        break;
      case "download":
        if (elementSource && !running) startDownload();
        break;
      case "delete-embed":
        if (elementSource) setDeleteOpen(true);
        break;
      case null:
        break;
    }
    return { kind: "done" };
  };

  return (
    <div
      className={placement === "lead" ? "mb-6" : "w-full"}
      data-youtube-source-player={source.videoId}
      data-youtube-player-placement={placement}
    >
      <div
        ref={surfaceRef}
        className="relative aspect-video overflow-hidden rounded-1 bg-black"
        data-source-video-surface
        onContextMenu={(event) => {
          // The menu opens here, at the pointer, asked for in this handler;
          // the element's own does not open over it, nor the page's.
          event.preventDefault();
          event.stopPropagation();
          menuRef.current?.open({ x: event.clientX, y: event.clientY });
        }}
      >
        {page.status === "ready" ? (
          <iframe
            ref={frameRef}
            src={page.url}
            title={`${title} on YouTube`}
            className="h-full w-full"
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
          />
        ) : (
          <>
            {/* A poster that will not load leaves the black frame (Е6.8). */}
            {poster && <MissingAwareImage src={poster} className="absolute h-full w-full object-contain" />}
            {page.status === "failed" && (
              <div className="absolute inset-0 flex items-center justify-center">
                <p className="rounded-1 bg-black/70 px-3 py-2 text-sm text-white">This video can't play inside Mine.</p>
              </div>
            )}
          </>
        )}
      </div>
      <SpecPointMenu handleRef={menuRef} spec={menuSpec} act={actOnMenu} surface={SOURCE_VIDEO_MENU_SURFACE} />
      <SourceVideoDownloadRow
        download={download}
        onRetry={startDownload}
        onCancel={() => {
          void cancelSourceVideoDownload(slug).catch((error) => console.error("Could not cancel the download:", error));
        }}
      />
      <a
        href={source.sourceUrl}
        className="mt-2 inline-block text-sm text-muted-foreground underline underline-offset-4 outline-none focus-visible:text-foreground"
        onClick={(event) => {
          event.preventDefault();
          openSource(source.sourceUrl);
        }}
      >Open Original</a>
      <DeleteSourceVideoDialog open={deleteOpen} onOpenChange={setDeleteOpen} onDelete={onDelete} />
    </div>
  );
}

/** Progress of Download Media under the player, never over it: the video
 *  stays watchable while it downloads. Steps without a known length
 *  (preparing, joining) show the indeterminate bar; only real bytes move
 *  the determinate one. A failure says why in its own sentence and offers
 *  the download again; a video kept for the next opening of the space says
 *  nothing (SPEC_DEEP_AUDIT.md, decisions of 14.10.2026). */
function SourceVideoDownloadRow({ download, onCancel, onRetry }: {
  download: SourceVideoDownloadState | null;
  onCancel: () => void;
  onRetry: () => void;
}) {
  if (!download || download.state === "done" || download.state === "cancelled" || download.state === "kept") return null;
  if (download.state === "failed") {
    return (
      <div className="mt-2 flex items-center gap-3" data-source-video-download="failed">
        <p className="flex-1 text-sm text-destructive">{download.message}</p>
        <Button type="button" variant="secondary" size="sm" onClick={onRetry}>Try Again</Button>
      </div>
    );
  }
  const label = download.state === "preparing"
    ? "Preparing…"
    : download.state === "finishing"
      ? "Joining video and sound…"
      : `Downloading ${download.percent}%`;
  return (
    <div className="mt-2 flex items-center gap-3" data-source-video-download={download.state}>
      <Progress
        value={download.state === "downloading" ? download.percent : null}
        className="flex-1"
        aria-label="Download progress"
      />
      <span className="shrink-0 text-sm tabular-nums text-muted-foreground">{label}</span>
      {/* The join is a process a cancel ends too (SPEC_AUDIT_FIXES.md, А7.5). */}
      <Button type="button" variant="secondary" size="sm" onClick={onCancel}>Cancel</Button>
    </div>
  );
}

export function DeleteSourceVideoDialog({ open, onOpenChange, onDelete }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDelete: () => Promise<void>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setSubmitting(false);
      setError(null);
    }
  }, [open]);

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-delete-source-video-dialog="">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete embed from element?</AlertDialogTitle>
          <AlertDialogDescription>
            The video link and its poster are removed from this element and cannot be restored. The poster file goes to the Trash unless another element uses it.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p className={MODAL_ERROR_CLASS}>{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={submitting}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={submitting}
            onClick={(event) => {
              event.preventDefault();
              void (async () => {
                try {
                  setSubmitting(true);
                  setError(null);
                  await onDelete();
                  onOpenChange(false);
                } catch (rawError) {
                  setError(rawError instanceof Error ? rawError.message : String(rawError));
                } finally {
                  setSubmitting(false);
                }
              })();
            }}
          >
            {submitting ? "Deleting…" : "Delete embed"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
