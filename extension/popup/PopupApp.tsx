import { createContext, memo, useContext, useState, useEffect, useCallback, useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { safeMarkdownUrl } from "@/lib/markdownUrl";
import { PlayBadge } from "@/components/PlayBadge";
import { Button } from "@/components/ui/button";
import { useClipperState } from "./hooks/useClipperState";
import { resolveCaptureResult } from "./lib/captureResult";
import { TypeSwitcher } from "./components/TypeSwitcher";
import { ChannelList } from "./components/ChannelList";
import { SaveButton } from "./components/SaveButton";
import { ScreenshotPreview } from "./components/ScreenshotPreview";
import { VaultSelect } from "./components/VaultSelect";
import { StandaloneSetup, StandaloneFolderRow } from "./components/StandaloneSetup";
import { emptyContentMessage } from "./lib/articleExtractionState";
import { fromSaveProtocol1 } from "./lib/legacyNames";
import { remoteMediaNotice as remoteMediaNoticeOf, type EmbeddedVideoPreview } from "./lib/messaging";
import { buildEmbeddedVideoPreviewMap, isVideoUrl, markdownMediaKeys, videoPreviewKey } from "./lib/videoPreview";
import { cn } from "@/lib/utils";

function VideoPosterPreview({
  posterUrl,
  title,
}: {
  posterUrl: string | null;
  title: string;
}) {
  return (
    // not-prose: inside the body preview, prose image margins would pad the poster.
    // The height stands before the poster loads (SPEC_CLIPPER.md, Layout).
    <div className="not-prose relative flex h-[120px] items-center justify-center overflow-hidden rounded-1 bg-accent" aria-label={title}>
      {posterUrl ? (
        <img
          src={posterUrl}
          alt=""
          loading="lazy"
          className="block max-h-[120px] w-auto max-w-full rounded-1 object-contain"
        />
      ) : (
        <div className="h-[120px] w-full bg-muted" />
      )}
      {/* The same play affordance the feed draws over still posters — a
          clipper-only badge variant was a contract violation. */}
      <PlayBadge />
    </div>
  );
}

/** What the body's Markdown needs to draw a video at its place. */
interface BodyMedia {
  videoBySrc: Map<string, EmbeddedVideoPreview>;
  fallbackPoster: string | null;
}

const BodyMediaContext = createContext<BodyMedia>({ videoBySrc: new Map(), fallbackPoster: null });

const NO_VIDEOS: EmbeddedVideoPreview[] = [];
const BODY_REMARK_PLUGINS = [remarkGfm];

// An extractor that registered a source already knows it is video, whatever
// the URL looks like; that answer outranks guessing from the extension,
// which API-style URLs (a method name, not a file type) do not carry.
function isBodyVideo(videoBySrc: BodyMedia["videoBySrc"], src: string | null | undefined): boolean {
  return videoBySrc.has(videoPreviewKey(src) ?? "") || isVideoUrl(src);
}

// At module level on purpose: React keeps a React element only while its type is the
// same function. Components made during a render are new types each time, so
// every render of the clipper recreated the body's pictures, and a picture
// loading again changed the panel's height, which rendered the clipper again
// (SPEC_CLIPPER.md, Layout).
const BODY_COMPONENTS: Components = {
  // A paragraph that is only a video holds a poster with `display: block`,
  // which a <p> may not contain.
  p: function BodyParagraph({ node, children, ...props }) {
    const { videoBySrc } = useContext(BodyMediaContext);
    const content = node?.children.filter((child) => child.type !== "text" || child.value.trim());
    const only = content?.length === 1 ? content[0] : undefined;
    return only?.type === "element" && only.tagName === "img" && isBodyVideo(videoBySrc, String(only.properties.src ?? ""))
      ? <div className="my-[0.75em]">{children}</div>
      : <p {...props}>{children}</p>;
  },
  img: function BodyImage({ src, alt, node: _node, ...props }) {
    const { videoBySrc, fallbackPoster } = useContext(BodyMediaContext);
    if (isBodyVideo(videoBySrc, src)) {
      const video = videoBySrc.get(videoPreviewKey(src) ?? "");
      return (
        <VideoPosterPreview
          posterUrl={video?.poster ?? fallbackPoster}
          title={video?.title || (alt ? `Video preview: ${alt}` : "Video preview")}
        />
      );
    }
    return <img src={src} alt={alt ?? ""} loading="lazy" {...props} />;
  },
};

const BodyMarkdown = memo(function BodyMarkdown({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={BODY_REMARK_PLUGINS} urlTransform={safeMarkdownUrl} components={BODY_COMPONENTS}>
      {text}
    </ReactMarkdown>
  );
});

/** The in-page overlay's controls (overlay-entry.tsx); absent in the window. */
interface MineOverlayControls {
  close: () => void;
  isHidden: () => boolean;
}

function mineOverlay(): MineOverlayControls | undefined {
  return (globalThis as unknown as { __mineOverlay?: MineOverlayControls }).__mineOverlay;
}

function TypeRow({
  current,
  onChange,
}: {
  current: Parameters<typeof TypeSwitcher>[0]["current"];
  onChange: Parameters<typeof TypeSwitcher>[0]["onChange"];
}) {
  return (
    <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border bg-chrome px-4">
      <span className="text-base text-muted-foreground">Type:</span>
      <TypeSwitcher current={current} onChange={onChange} />
    </div>
  );
}

export function PopupApp() {
  const clipper = useClipperState();

  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveWarning, setSaveWarning] = useState<string | null>(null);
  // How many media the Save left as links to their sites (SPEC_DEEP_AUDIT.md, Н10).
  const [remoteMediaNotice, setRemoteMediaNotice] = useState<string | null>(null);
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null);
  // Access to the folder of the waiting save came back (SPEC_DEEP_AUDIT.md,
  // Е3.7): the refusal it answered with no longer holds.
  const [seenAccessNotice, setSeenAccessNotice] = useState<string | null>(null);
  if (clipper.folderAccessNotice !== seenAccessNotice) {
    setSeenAccessNotice(clipper.folderAccessNotice);
    if (clipper.folderAccessNotice) {
      setSaveError(null);
      setRecoveryMessage(null);
    }
  }

  // Context-aware close: in the overlay (content-script isolated world)
  // `window.close()` would try to close the whole tab because `window`
  // refers to the page's own windowProxy. The overlay entry exposes
  // __mineOverlay.close() which just unmounts the overlay host.
  // In window-entry fallback (detached popup window) __mineOverlay is
  // undefined and window.close() correctly closes the popup window.
  const closeClipper = useCallback(() => {
    const overlay = mineOverlay();
    if (overlay) overlay.close();
    else window.close();
  }, []);

  const handleSave = useCallback(async () => {
    setSaveError(null);
    const result = await clipper.save();
    if (!result) return;
    if (result.ok) {
      setSaved(true);
      setSaveWarning(result.warning ?? null);
      const remoteMedia = "remoteMedia" in result && typeof result.remoteMedia === "string" ? result.remoteMedia : null;
      setRemoteMediaNotice(remoteMedia);
      // A Save that says something stays open for it to be read.
      if (!result.warning && !remoteMedia) setTimeout(closeClipper, 1200);
    } else if (!("shownWithCollections" in result)) {
      setSaveError(result.error ?? "Failed to save");
    }
    // A collection without a page tells why under the collection list, not
    // here (SPEC_COLLECTIONS_OBSIDIAN_LINKS.md, К7).
  }, [clipper.save, closeClipper]);

  // Cmd+Enter to save, the arrows to change the type, Escape to close the
  // window. Listener on window in CAPTURE phase so page scripts cannot
  // swallow the keys before the clipper sees them; it handles them only while
  // the keyboard is in the clipper. The overlay is not modal: the page keeps
  // its keys until the person clicks into the panel, and Escape never closes
  // the overlay (SPEC_CLIPPER.md, «Доработки после живого просмотра», Р5).
  useEffect(() => {
    // On the detached-popup fallback path (service pages) the overlay host
    // doesn't exist: the entire document IS the clipper, and the generic
    // text-field check is correct.
    function activeIsOverlayTextField(): boolean {
      const host = document.querySelector("[data-mine-clipper-overlay]");
      // Walk shadow roots: activeElement retargets to the shadow host,
      // so we descend until we reach the true leaf focused node.
      function drillToLeaf(start: Element | null): Element | null {
        let el = start;
        while (el) {
          const shadow = (el as HTMLElement & {
            shadowRoot?: ShadowRoot | null;
          }).shadowRoot;
          if (shadow?.activeElement) el = shadow.activeElement;
          else return el;
        }
        return null;
      }
      function isText(el: Element | null): boolean {
        if (!el) return false;
        const tag = el.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") return true;
        if ((el as HTMLElement).isContentEditable) return true;
        return false;
      }
      if (!host) {
        // Detached-popup path: entire document is ours.
        return isText(drillToLeaf(document.activeElement));
      }
      // Overlay path: defer only if focus is inside our host.
      if (!host.contains(document.activeElement)) return false;
      return isText(drillToLeaf(document.activeElement));
    }
    function focusedLeaf(): Element | null {
      let node: Element | null = document.activeElement;
      while (node) {
        const shadow = (node as HTMLElement & { shadowRoot?: ShadowRoot | null }).shadowRoot;
        if (!shadow?.activeElement) return node;
        node = shadow.activeElement;
      }
      return null;
    }
    // On a page, the arrows belong to the page (scrolling, a video) unless
    // the keyboard is in the clipper; the detached window is all clipper.
    function focusInsideClipper(): boolean {
      const host = document.querySelector("[data-mine-clipper-overlay]");
      return !host || host.contains(document.activeElement);
    }
    function hasOpenFloatingLayer(): boolean {
      const host = document.querySelector("[data-mine-clipper-overlay]");
      const scope: ParentNode = (host as HTMLElement & { shadowRoot?: ShadowRoot | null })
        ?.shadowRoot ?? document;
      return scope.querySelector('[data-slot="dropdown-menu-content"]') !== null;
    }
    function onKeyDown(e: KeyboardEvent) {
      // Hidden for a screenshot or a crop, the clipper is still open, but
      // the keyboard belongs to the page and the crop until it comes back:
      // Escape there cancels the crop, not the clipper (SPEC_AUDIT_FIXES.md,
      // Ф6, В4.3).
      if (mineOverlay()?.isHidden()) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        // The page keeps its keys until the person clicks into the overlay
        // (SPEC_CLIPPER.md, «Доработки после живого просмотра», Р5).
        if (!focusInsideClipper()) return;
        e.preventDefault();
        // The same rule as the Save button: a screenshot waits for the frame
        // being taken (В4.5).
        if (clipper.canSave) void handleSave();
        return;
      }
      if (e.key === "Escape") {
        // The overlay closes only by its close button and Save (Р5); Escape
        // stays the page's, and the panel's own layers handle theirs.
        if (mineOverlay()) return;
        // Escape climbs the layers, innermost first: a search field clears
        // its query (or blurs), an open dropdown closes itself. This capture
        // listener fires before either of them, so it must stand down while
        // any inner surface still has a claim — otherwise Escape in the
        // space search tears down the whole clipper.
        if (activeIsOverlayTextField()) return;
        if (hasOpenFloatingLayer()) return;
        closeClipper();
        return;
      }
      // Tab moves focus between the clipper's controls; the left and right
      // arrows change the type (SPEC_CLIPPER.md, keyboard; А6.9). Arrows in a
      // text field move the caret, and an open list keeps its own keys.
      if (
        (e.key === "ArrowLeft" || e.key === "ArrowRight")
        && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
      ) {
        if (!focusInsideClipper()) return;
        if (activeIsOverlayTextField()) return;
        if (hasOpenFloatingLayer()) return;
        if (clipper.metadata?.detectedType === "image") return;
        e.preventDefault();
        e.stopPropagation();
        const order = ["content", "screenshot", "link"] as const;
        const idx = order.indexOf(clipper.currentType as typeof order[number]);
        const step = e.key === "ArrowLeft" ? -1 : 1;
        const nextIndex = ((idx < 0 ? 0 : idx) + step + order.length) % order.length;
        clipper.setCurrentType(order[nextIndex]!);
        // Focus on a type segment follows the choice, as in a radio group:
        // Space on the focused segment must not pick the old type back.
        const leaf = focusedLeaf();
        const switcher = leaf?.closest("[data-clipper-type-switcher]");
        switcher?.querySelectorAll<HTMLButtonElement>("button")[nextIndex]?.focus({ preventScroll: true });
      }
    }
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [handleSave, closeClipper, clipper.canSave, clipper.currentType, clipper.setCurrentType, clipper.metadata?.detectedType]);

  const { metadata, articleData } = clipper;
  const capture = resolveCaptureResult(clipper.currentType, metadata, articleData);
  const resolvedBody = capture.body;
  const ogImage = capture.kind === "image"
    ? capture.imageUrl
    : metadata?.image ?? null;
  const embeddedVideoPreviews = articleData?.embeddedVideos ?? NO_VIDEOS;
  const videoFallbackPoster = /(?:twitter\.com|x\.com)\/[^/]+\/status\/\d+/i.test(metadata?.url ?? "")
    ? null : ogImage;
  const embeddedVideoBySrc = useMemo(() => {
    return buildEmbeddedVideoPreviewMap(embeddedVideoPreviews);
  }, [embeddedVideoPreviews]);
  const bodyMedia = useMemo<BodyMedia>(
    () => ({ videoBySrc: embeddedVideoBySrc, fallbackPoster: videoFallbackPoster }),
    [embeddedVideoBySrc, videoFallbackPoster],
  );
  // A video the body holds is drawn at its place there; the strip above the
  // text keeps only videos the body does not have (SPEC_CLIPPER.md, «Пост с
  // цитатой как в оригинале», rule 3).
  const bodyMediaKeys = useMemo(() => markdownMediaKeys(resolvedBody.text), [resolvedBody.text]);
  const stripVideoPreviews = useMemo(
    () => embeddedVideoPreviews.filter((video) => !bodyMediaKeys.has(videoPreviewKey(video.src) ?? "")),
    [embeddedVideoPreviews, bodyMediaKeys],
  );
  // A picture has no height until it loads and its size is not known before
  // that: a body that holds one takes the box's whole limit from the first
  // frame, so nothing below the box moves when the picture arrives
  // (SPEC_CLIPPER.md, Layout).
  const bodyHoldsPicture = resolvedBody.source !== "selection" && bodyMediaKeys.size > 0;
  const hasTypeRow = metadata?.detectedType !== "image";
  const previous = clipper.previousOperation;
  // An earlier build journaled the clip in the names of save protocol 1.
  const previousPayload = previous?.payload ? fromSaveProtocol1(previous.payload) : null;
  const previousSavePanel = previous && (
    <div className="grid gap-2 border-b border-border p-3" data-clipper-previous-save="">
      <p className="text-sm font-semibold">A previous clip from this page has an unresolved save.</p>
      <p className="text-sm text-muted-foreground">This is not the current clip. Checking the previous clip does not save this one.</p>
      <details className="text-sm">
        <summary>{typeof previous.payload?.title === "string" ? previous.payload.title : "Previous clip details"}</summary>
        <p className="break-words">Folder: {previous.folderLabel ?? previous.vaultPath ?? "Original browser folder"}</p>
        <p className="break-words">Source: {previous.sourceUrl ?? "Unavailable"}</p>
        <p>Type: {typeof previousPayload?.frontmatter_type === "string" ? previousPayload.frontmatter_type : "Unavailable"}</p>
        {Array.isArray(previous.payload?.tags) && <p>Collections: {previous.payload.tags.filter((tag): tag is string => typeof tag === "string").join(", ")}</p>}
        {typeof previous.payload?.body === "string" && <p className="whitespace-pre-wrap">{previous.payload.body.slice(0, 500)}</p>}
        {!previous.payload && <p>Original content is unavailable. Only the recorded save outcome can be checked.</p>}
      </details>
      <Button variant="secondary" disabled={clipper.saving} onClick={() => {
        void clipper.recoverPreviousSave().then((result) => {
          if (!result) return;
          const message = result.ok || result.outcome === "committed"
            ? "The previous clip was saved. This new clip has not been saved."
            : result.terminal_rejected === true
              ? "The previous clip was rejected before writing files. This new clip has not been saved."
              : result.error ?? "The previous save outcome is still unknown.";
          const said = [message, result.warning, remoteMediaNoticeOf(result)].filter(Boolean).join(" ");
          setRecoveryMessage(said);
        }).catch((cause) => setRecoveryMessage(cause instanceof Error ? cause.message : String(cause)));
      }}>Check previous save</Button>
      {previous.executor === "browser" && <Button variant="secondary" disabled={clipper.saving} onClick={() => {
        void clipper.restorePreviousFolder().then((result) => {
          if (result && !result.ok) setRecoveryMessage(result.error ?? "Could not open folder recovery");
        }).catch((cause) => setRecoveryMessage(cause instanceof Error ? cause.message : String(cause)));
      }}>Restore previous folder access</Button>}
      {!clipper.allowDifferentClip && <Button variant="ghost" disabled={clipper.saving} onClick={clipper.confirmDifferentClip}>This is a different clip</Button>}
    </div>
  );

  if (clipper.state === "loading") {
    return <LoadingState />;
  }

  if (clipper.state === "error") {
    return <ErrorState message={clipper.error ?? "Unknown error"} />;
  }

  if (clipper.saveMode === "unconfigured" && !clipper.pendingOperation) {
    return (
      <>
      {previousSavePanel}
      {recoveryMessage && <p className="p-3 text-sm" role="status">{recoveryMessage}</p>}
      {clipper.folderAccessNotice && <p className="p-3 text-sm" role="status">{clipper.folderAccessNotice}</p>}
      <StandaloneSetup
        canPickFolder={clipper.canPickFolder}
        folderName={clipper.standaloneFolder}
        diagnosis={clipper.nativeStatusError}
        nativeConnected={clipper.nativeConnected}
        onRetryConnection={clipper.retryConnection}
        onChooseNativeFolder={clipper.addSpace}
        onChooseFolder={clipper.chooseFolder}
        onRegrantAccess={clipper.regrantFolder}
        onClose={closeClipper}
      />
      </>
    );
  }

  const footerError = saveError ?? clipper.nativeStatusError;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {previousSavePanel}
      {recoveryMessage && <p className="p-3 text-sm" role="status">{recoveryMessage}</p>}
      {clipper.saveMode === "standalone" && (
        <StandaloneFolderRow folderName={clipper.standaloneFolder} canOpenApp={clipper.canOpenApp} onRetryConnection={clipper.retryConnection} onChooseNativeFolder={clipper.addSpace} onClose={closeClipper} />
      )}
      {clipper.saveMode !== "standalone" && clipper.selectedVault && (
        <VaultSelect
          value={clipper.selectedVault}
          options={clipper.knownVaults}
          onChange={clipper.switchVault}
          onReveal={(path) => {
            void clipper.revealSpace(path).then((result) => {
              setSaveError(result.ok ? null : result.error);
            });
          }}
          onAddSpace={clipper.addSpace}
          onClose={closeClipper}
          canOpenApp={clipper.canOpenApp}
          onRetryConnection={clipper.retryConnection}
        />
      )}

      <fieldset disabled={clipper.savePinned || clipper.pendingOperation || clipper.saving} className="contents">
      {hasTypeRow && (
        <TypeRow current={clipper.currentType} onChange={clipper.setCurrentType} />
      )}
      </fieldset>

      <div className="mine-clipper-body" data-after-type={hasTypeRow ? "true" : "false"}>
        {/* Elastic model: the only nodes that compress under a short
            viewport are the preview surfaces themselves — an image scales
            down (object-contain), the article box shrinks onto its own
            scroll. Buttons, the channel picker's quantized list and the save
            stack keep their heights, so nothing overlaps and nothing
            disappears. min-h-0 lets the flex chain pass the squeeze down to
            those elastic boxes. */}
        <div className="mine-clipper-section-stack min-h-0" data-clipper-preview-stack="">
          {clipper.currentType === "link" && (
            <div className="space-y-1.5 rounded-1 border border-border p-2">
              {ogImage && (
                <div className="flex h-[120px] items-center justify-center rounded-1 bg-accent">
                  <img
                    src={ogImage}
                    alt=""
                    className="block max-h-[120px] w-auto max-w-full rounded-1 object-contain"
                  />
                </div>
              )}
              <p className="truncate text-sm font-semibold">{clipper.title}</p>
              {metadata?.description && (
                <p className="line-clamp-2 text-sm text-muted-foreground">{metadata.description}</p>
              )}
              <p className="truncate text-sm text-tertiary-foreground">{capture.sourceUrl}</p>
            </div>
          )}

          {clipper.currentType === "content" && (
            <div
              className={cn("min-h-24 overflow-y-auto rounded-1 border border-border p-2", bodyHoldsPicture ? "h-[280px]" : "max-h-[280px]")}
              data-clipper-scrollbar=""
              data-clipper-preview=""
            >
              {/* The post goes on without a video the helper's tool could
                  not get; first in the box, so it is read before Save
                  (SPEC_CLIPPER.md, 3d, В4). */}
              {articleData?.videoNotice && clipper.articleExtractionState !== "loading" && (
                <p role="status" className="mb-1.5 text-sm text-muted-foreground" data-clipper-video-notice="">
                  {articleData.videoNotice}
                </p>
              )}
              {metadata?.detectedType === "video" && embeddedVideoPreviews.length === 0 && videoFallbackPoster && (
                <VideoPosterPreview posterUrl={videoFallbackPoster} title="Video preview" />
              )}
              {stripVideoPreviews.length > 0 && (
                <div className="space-y-1.5">
                  {stripVideoPreviews.map((video, index) => (
                    <VideoPosterPreview
                      key={`${video.src ?? video.poster ?? "video"}-${index}`}
                      posterUrl={video.poster ?? videoFallbackPoster}
                      title={video.title || "Video preview"}
                    />
                  ))}
                </div>
              )}
              {resolvedBody.source === "selection" ? (
                <div className="mt-1.5">
                  <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
                    Selected text · {resolvedBody.text.length} characters
                  </p>
                  <blockquote className="mt-1 border-l-2 border-border pl-2 text-sm italic text-foreground whitespace-pre-wrap">
                    {resolvedBody.text}
                  </blockquote>
                </div>
              ) : clipper.articleExtractionState === "loading" ? (
                <div className="mt-1.5 flex items-center gap-2 text-sm text-muted-foreground">
                  <div className="size-3 animate-spin rounded-round border-[1.5px] border-border border-t-foreground" />
                  {metadata?.detectedType === "video" ? "Loading transcript..." : "Extracting content..."}
                </div>
              ) : resolvedBody.text ? (
                <div className="mine-clipper-article-preview prose prose-sm mt-1.5 max-w-none">
                  <BodyMediaContext.Provider value={bodyMedia}>
                    <BodyMarkdown text={resolvedBody.text} />
                  </BodyMediaContext.Provider>
                </div>
              ) : (
                <p className="mt-1.5 text-sm text-muted-foreground">
                  {clipper.articleExtractionState === "empty" || clipper.articleExtractionState === "failed"
                    ? emptyContentMessage(metadata, clipper.articleExtractionState, articleData)
                    : metadata?.description || "No content extracted"}
                </p>
              )}
            </div>
          )}

          {clipper.currentType === "image" && ogImage && (
            <div className="flex h-[220px] min-h-24 shrink justify-center overflow-hidden rounded-1 border border-border bg-accent" data-clipper-preview="">
              <img
                src={ogImage}
                alt=""
                className="block max-h-[220px] min-h-0 w-auto max-w-full rounded-1 object-scale-down"
              />
            </div>
          )}

          {/* Shown before the first frame too: a failed first capture keeps
              the editor and offers Retake beside its reason (Б4.6). */}
          {clipper.currentType === "screenshot" && (
            <ScreenshotPreview
              dataUrl={clipper.screenshotDataUrl}
              onRetake={clipper.retakeScreenshot}
              onCrop={clipper.startCropMode}
              cropSupported={clipper.cropSupported}
              capturing={clipper.capturing}
              error={clipper.captureError}
            />
          )}
        </div>

        <fieldset disabled={clipper.savePinned || clipper.pendingOperation || clipper.saving} className="contents">
        <ChannelList
          channels={clipper.channels}
          loading={clipper.channelsLoading}
          error={clipper.channelsError}
          notice={clipper.channelsNotice}
          createError={clipper.collectionError}
          onRetry={clipper.retryChannels}
          selectedTags={clipper.selectedTags}
          onToggle={clipper.toggleTag}
          onCreate={clipper.createChannel}
        />
        </fieldset>
        <div className="mine-clipper-section-stack shrink-0">
          {/* The error sits above the button: below it, a short viewport
              would push the one line that explains the failure off screen. */}
          {footerError && !saved && (
            <p className="text-sm text-destructive" data-clipper-save-error="">
              {footerError}
            </p>
          )}
          {clipper.nativeStatusError && !saved && !clipper.reconnecting && (
            <Button variant="secondary" disabled={clipper.connectionChecking} onClick={() => void clipper.retryConnection(true)}>
              {clipper.connectionChecking ? "Connecting…" : "Retry connection"}
            </Button>
          )}
          {clipper.destinationNotice && !saved && (
            <p role="status" className="text-sm text-muted-foreground" data-clipper-destination-notice="">
              {clipper.destinationNotice}
            </p>
          )}
          {clipper.folderAccessNotice && !saved && (
            <p role="status" className="text-sm text-muted-foreground">{clipper.folderAccessNotice}</p>
          )}
          {clipper.openClipNotice && !saved && (
            <p role="status" className="text-sm text-muted-foreground" data-clipper-open-clip-notice="">{clipper.openClipNotice}</p>
          )}
          {saveWarning && <p className="text-sm text-muted-foreground" role="status">{saveWarning}</p>}
          {remoteMediaNotice && (
            <p className="text-sm text-muted-foreground" role="status" data-clipper-remote-media="">{remoteMediaNotice}</p>
          )}
          {clipper.pendingOperation && clipper.saveMode === "standalone" && !clipper.saving && !saved && (
            <Button variant="secondary" disabled={clipper.saving} onClick={() => {
              void clipper.regrantFolder().then((result) => { if (!result.ok && result.error) setSaveError(result.error); });
            }}>Restore original folder access</Button>
          )}
          <SaveButton
            count={clipper.selectedTags.length}
            state={saved ? "saved" : clipper.saving ? "saving" : "idle"}
            onClick={handleSave}
            checkingOutcome={clipper.pendingOperation}
            disabled={!clipper.canSave}
          />
        </div>
      </div>
    </div>
  );
}

// --- Helpers ---

function LoadingState() {
  return (
    <div className="flex min-h-40 flex-col items-center justify-center gap-3 text-muted-foreground">
      <div className="size-4 animate-spin rounded-round border-[1.5px] border-border border-t-foreground" />
      <p className="text-sm">Loading...</p>
    </div>
  );
}

function ErrorState({ message }: { message: string }) {
  return (
    <div className="flex min-h-40 flex-col items-center justify-center gap-3 text-center">
      <div className="flex size-8 items-center justify-center rounded-1 border border-destructive text-base font-semibold text-destructive">
        !
      </div>
      <p className="max-w-[280px] text-sm text-muted-foreground">{message}</p>
    </div>
  );
}
