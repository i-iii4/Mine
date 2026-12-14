import { roleMs, scrollBehavior, type MotionOptions } from "@/lib/motion";
import { lastInputIsKey } from "@/lib/motionInput";
import { commandById } from "@/lib/commandRegistry";
import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  type ComponentProps,
  type CSSProperties,
  type HTMLAttributes,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import { useDraggable } from "@dnd-kit/core";
import type { ExtraProps } from "react-markdown";
import {
  CloudDownload,
  Expand,
  ExternalLink,
  GripVertical,
  MoreHorizontal,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ChromeCloseButton } from "@/components/ChromeCloseButton";
import { ChromeRow, ChromeActions } from "@/components/ChromeRow";
import {
  MetadataRow,
  MetadataLinkValue,
  METADATA_LABEL_CLASSES,
  METADATA_VALUE_BASE_CLASSES,
} from "@/components/MetadataRow";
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
import {
  Dialog,
  DialogCancel,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { MODAL_DETAIL_CLASS, MODAL_ERROR_CLASS } from "@/components/ui/modal-window";
import type {
  ElementAssociationGroup,
  DeleteMediaAssetPlan,
  IndexedElement,
  LightElement,
  MediaAssetRef,
  MenuAction,
  MenuAnswer,
  MenuSpec,
  TagCount,
  PendingPartRow,
} from "@/types";
import { inlineMediaOccurrenceIndex, markdownSourceByteOffset } from "@/lib/markdownWikilinks";
import { decodeLocalMarkdownUrl } from "@/lib/markdownWikilinks";
import {
  mediaUrl,
  previewAssetUrl,
  thumbnailUrl,
  domainFromUrl,
  isSafeUrl,
  fallbackThumbsRoot,
  withRetry,
} from "@/lib/assets";
import { useElementPicturesVersion } from "@/lib/pictureVersions";
import {
  CLOUD_BADGE_DELAY_MS,
  CLOUD_DOWNLOADING_LABEL,
  CLOUD_OFFLINE_LABEL,
} from "@/lib/cloudContent";
import { cn } from "@/lib/utils";
import { TOP_ROW_COVER } from "@/lib/topRowMaterial";
import { usePreviewFileRetry } from "@/hooks/usePreviewFileRetry";
import { mediaAssetErrorMessage, SPACE_IDENTITY_IN_CLOUD_TEXT } from "@/lib/mediaAssetErrors";
import { noteTextEndWithin, releaseTextCaret } from "@/lib/noteTextEnd";
import { MissingAwareImage } from "./MissingAwareImage";
import { getDisplayTitle, getFallbackLabel, getNavigationLabel } from "@/lib/displayTitle";
import { armMediaFileDrag, getElement, icloudDownloadProgress, prepareDeleteMediaAsset } from "@/lib/commands";
import { logFailure } from "@/lib/appLog";
import { openPlaceOf, type OpenPlace } from "@/lib/openPlace";
import { menuPlateOf } from "@/lib/floatingLayer";
import { useHoverIntent, type HoverIntentHandle } from "@/hooks/useHoverIntent";
import { useHoverPreviewOpener } from "@/hooks/useHoverPreviewOpener";
import { hoverPreviewBesidePanel, hoverPreviewOutsideBesidePanel, type HoverPreviewNodeTarget } from "@/lib/hoverPreviewWindow";
import { outsideElementContent, outsideLook } from "@/lib/outsidePreviewSource";
import { RestingPointer } from "@/lib/restingPointer";
import {
  findPreviewTileForSource,
  normalizeDetailPreviewManifest,
} from "@/lib/feedPreview";
import {
  DETAIL_CONTENT_MAX_WIDTH_PX,
  detailLayout,
  detailMediaFrameStyle,
  detailMediaMaxHeightStyle,
  detailMediaSize,
  detailRailGridTemplate,
  sameMediaProportion,
  type DetailMediaSize,
} from "@/lib/detailLayout";
import { isPanelButton, isPanelRowItem } from "@/lib/detailPanelRows";
import { parseYoutubeSource, youtubeCoverReference } from "@/lib/youtubeSource";
import { YoutubeSourcePlayer } from "@/components/YoutubeSourcePlayer";
import {
  setActiveMineTextSelectionDragPayload,
  type MineTextSelectionDragPayload,
} from "@/lib/textSelectionDrag";
import {
  placeTextSelectionActionBar,
  TEXT_SELECTION_ACTION_BAR_HEIGHT_PX,
  TEXT_SELECTION_ACTION_BAR_VIEWPORT_MARGIN_PX,
  type TextSelectionAnchorRect,
  type TextSelectionSafeBounds,
} from "@/lib/textSelectionActionBarPlacement";
import { ArticleAudioControls } from "./ArticleAudioControls";
import { ARTICLE_AUDIO_ENABLED } from "@/lib/featureFlags";
import { ElementConnectMenu, ElementMoreMenu } from "./ElementHoverMenu";
import { noFocusBackAfterPress } from "@/lib/openMenus";
import {
  ELEMENT_REFERENCE_ROW_ESTIMATED_HEIGHT_PX,
  ELEMENT_REFERENCE_ROW_GAP_PX,
  ElementReferenceButton,
  ElementReferenceRow,
} from "./ElementReferenceRow";
import { ReadOnlyElementPreview } from "./FeedElement";
import { findArticleAnchor, parseArticleAnchor } from "@/lib/reading/anchors";
import { noteSurface } from "@/lib/editing/noteSurface";
import { ArticleMarkdown, MEDIA_STACK_CLASSES, warmArticleReading, type ArticleLead } from "./reading/ArticleMarkdown";
import { mediaControlsClasses } from "./reading/mediaControls";
import { useNoteEmbedLookups } from "./reading/NoteEmbed";
import { useTaskToggles } from "./reading/TaskCheckbox";
import { NoteEditingSwitch } from "./editing/noteEditingSwitch";
import { useDetailMotionGate } from "./detailMotionGate";
import { useDetailFrame } from "./detailFrame";
import type { EditorLead, EditorTextSelection } from "./editing/NoteEditor";
import { EditorImagePlacementContext } from "./editing/editorImagePlacement";
import { actOnReadingPart, clickEvent } from "./reading/readingIntents";
import { MenuSpecView, menuSurfaceClass } from "./MenuSpecView";
import { SpecPointMenu, type SpecPointMenuHandle } from "./SpecPointMenu";
import { microPreviewFromIndexedElement, microPreviewFromLightElement } from "./MicroPreviewThumbnail";
import { ElementRow } from "./ElementRow";
import { HoverPreviewWindowLayer, useHoverPreviewWindow } from "./HoverPreviewWindow";
import { ElementRowActions, elementRowActionsReservePx } from "./ElementRowActions";
import { deriveSearchResultRow } from "@/lib/searchResultRow";
import { associationHeading, authorFeedHint } from "@/lib/elementAssociations";
import { useElementAssociations } from "@/hooks/useElementAssociations";
import { useDetailPanelRowKeys, type PanelRowMenuRequest } from "@/hooks/useDetailPanelRowKeys";
import {
  OpenElementHereContext,
  keyPlace,
  offerOf,
  useBarCommands,
  useKeyboardPlace,
  type CommandAct,
  type KeyboardPlace,
} from "@/lib/barCommands";
import type { ImagePreviewRequest, ImagePreviewSibling } from "./ImagePreviewOverlay";
import { COPY_PATH_FAILED_TITLE, copyTextToClipboard } from "@/lib/clipboard";
import { mediaAssetSpec, mediaMenuItemId, newElementSpec } from "@/lib/openElementMenus";
import { COPY_LARGEST_NOTE, useMediaFilesCopy } from "@/hooks/useMediaFilesCopy";
import { useSpecMenu } from "@/hooks/useSpecMenu";
import {
  READ_ELEMENT_FAILED_TITLE,
  dismissActionFailure,
  reportActionError,
} from "@/lib/actionFailures";
import { openLinkInBrowser, revealInFinder } from "@/lib/systemActions";

// The open element's layout (SPEC_FRONTEND.md, «Раскладка открытого элемента»;
// user's decisions of 07.10.2026 and 16.10.2026): the side panel never takes
// space from the content. The content stands at its full width centred
// between the sidebar and the fixed 20rem panel while the equal margins on
// either side of it are at least one inset; past that the view stacks at
// once, content centred and the panel's sections under it, centred and no wider
// than the reading column. Scroll content and fixed metadata share one grid's
// columns; insets and the top offset are the shell's interval (global.css,
// `--element-content-pad`).
const DETAIL_RAIL_GRID_CLASSES = "grid w-full pt-[var(--element-content-pad)]";
/// The fixed panel layer's grid: one row as tall as the open element, so the
/// panel's column is bounded by it and scrolls its own sections (Р8). The top
/// inset lives inside the panel's scroll, as the content's does.
const DETAIL_PANEL_LAYER_GRID_CLASSES = "grid h-full w-full grid-rows-[minmax(0,1fr)]";
/// Stacked, the panel's band fills the rest of the element's height.
const DETAIL_STACKED_LAYOUT_CLASSES =
  "grid min-h-full w-full grid-cols-[var(--element-content-pad)_minmax(0,1fr)_var(--element-content-pad)] grid-rows-[auto_1fr] pt-[var(--element-content-pad)]";
/// Stacked, the panel's sections are no wider than the reading column (Р4).
const DETAIL_STACKED_PANEL_STYLE: CSSProperties = { maxWidth: DETAIL_CONTENT_MAX_WIDTH_PX };
/// `--element-content-pad` until its probe is measured: the shell's interval
/// (global.css, `--shell-rhythm`).
const DETAIL_CONTENT_PAD_FALLBACK_PX = 16;
/// The height limit every media frame of the open element reads (Р7).
const DETAIL_ROOT_STYLE = detailMediaMaxHeightStyle();
/// The rows over the open element (SPEC_GLASS_ROW.md, СР3; `--top-row-cover`,
/// glassRow.css): the element reaches up under them on its own background,
/// its scroll passes under them and starts below them, 0 in the row's usual
/// look. Scrolling to a place keeps it below them.
const DETAIL_SCROLL_STYLE: CSSProperties = { paddingTop: TOP_ROW_COVER, scrollPaddingTop: TOP_ROW_COVER };
/// The panel's scroll reaches up under the rows out of its column, which
/// stands below them, and starts below them as the content does.
const DETAIL_PANEL_SCROLL_STYLE: CSSProperties = {
  marginTop: `calc(-1 * ${TOP_ROW_COVER})`,
  paddingTop: TOP_ROW_COVER,
  scrollPaddingTop: TOP_ROW_COVER,
};
const DETAIL_COVER_PROBE_STYLE: CSSProperties = { height: TOP_ROW_COVER };
/// A medium whose frame knows its size fills the frame exactly (Р6).
const DETAIL_MEDIA_FILL_CLASSES = "absolute inset-0 size-full object-contain";
const DETAIL_METADATA_PANEL_MIN_WIDTH_PX = 240;
/// Under the last of the content, the text's column and the panel beside it or
/// under it: the inset the same content has above it (decision of 25.11.2026,
/// SPEC_FRONTEND.md, Р8).
export const DETAIL_BOTTOM_PAD_CLASS = "pb-[var(--element-content-pad)]";
const HOVER_PREVIEW_WIDTH = 240;
const HOVER_PREVIEW_FALLBACK_HEIGHT = 320;
const HOVER_PREVIEW_GAP = 8;
const HOVER_PREVIEW_VIEWPORT_MARGIN = 16;
const TEXT_SELECTION_ACTION_BAR_FALLBACK_WIDTH_PX = 296;

interface DetailProps {
  element: LightElement | IndexedElement;
  scrollAnchor?: string | null;
  vaultPath: string;
  thumbsRootPath?: string;
  isClosing?: boolean;
  topChromeMode?: "classic" | "external";
  /** Closes the element; `byKey` when Escape closed it, so the top rows land at
   *  once at every level (SPEC_MOTION_LEVELS.md, УД4, В1). */
  onClose: (options?: MotionOptions) => void;
  onNavigate: (direction: "prev" | "next" | "up" | "down") => void;
  tags: TagCount[];
  currentTag?: string;
  onToggleTag: (slug: string, tag: string, hasTag: boolean) => void;
  onCreateAndAssign: (tag: string, elementSlug: string) => void;
  onTagsChanged: () => void;
  onRequestRename: (element: LightElement | IndexedElement) => void;
  onRequestDelete: (slug: string) => void;
  onCreateMediaAssetElement?: (asset: MediaAssetRef, tag: string) => Promise<void>;
  onCreateChannelAndMediaAssetElement?: (asset: MediaAssetRef, tag: string) => Promise<void>;
  onRenameMediaAsset?: (asset: MediaAssetRef, newStem: string) => Promise<void>;
  onRemoveMediaAssetFromElement?: (asset: MediaAssetRef) => Promise<void>;
  onDeleteMediaAsset?: (asset: MediaAssetRef) => Promise<void>;
  /** Delete Embed of the video `videoId` of the element (МТ11.7). */
  onDeleteSourceVideo?: (slug: string, videoId: string) => Promise<void>;
  onSourceVideoDownloaded?: () => Promise<void>;
  onOpenImagePreview?: (preview: ImagePreviewRequest) => void;
  onOpenRelatedNote: (slug: string, place?: OpenPlace) => void;
  /** Opens the feed of one author's elements (SPEC_ELEMENT_ASSOCIATIONS.md). */
  onOpenAuthorFeed?: (author: string, place?: OpenPlace) => void;
  onTextSelectionDrop?: (payload: MineTextSelectionDragPayload, tag: string) => void;
  onCreateChannelAndTextSelectionElement?: (
    payload: MineTextSelectionDragPayload,
    tag: string,
  ) => Promise<void>;
  onTextSelectionDelete?: (payload: MineTextSelectionDragPayload) => void | Promise<void>;
  /** What the sizes the layout takes from the window read (Р1, Р3, Р7): the
   *  app window (`window`, the element shown alone) or the open element's own
   *  frame (`frame`, its window over the right part and the full page it
   *  becomes, SPEC_ELEMENT_PEEK.md, О8, О17). */
  sizedBy?: "window" | "frame";
  /** This element is the open one: not leaving (its full page dissolving, its
   *  window going). Only the open element's keys act and stand on the bottom bar
   *  (SPEC_KEYBOARD.md, «Доступность команд»). The page always says; an
   *  element shown alone is the open one. */
  commandsActive?: boolean;
}

function isIndexedElement(element: LightElement | IndexedElement): element is IndexedElement {
  return "tags" in element;
}

/// A light element's body this long may be the start the feed carries: the
/// index cuts it at `LIGHT_ELEMENT_BODY_PREVIEW_CHARS` (220) characters
/// (storage/index.rs); counted here in UTF-16 units, with room for a cut
/// that ends inside a pair.
const LIGHT_BODY_PREVIEW_MIN_LENGTH = 218;

function mayBeLightBodyPreview(body: string): boolean {
  return body.length >= LIGHT_BODY_PREVIEW_MIN_LENGTH;
}

/** The quiet line of the notice when the element shows only the feed's start
 *  of its text (Е6.13). */
export const ONLY_TEXT_BEGINNING_SHOWN = "The open element shows only the beginning of its text.";

type HoverPreviewPosition = {
  top: number;
  left: number;
};

type HoverPreviewBounds = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

type HoveredRelatedNote = {
  rowKey: string;
  slug: string;
};

const noopMediaAssetConnect = async (_asset: MediaAssetRef, _tag: string) => {};
const noopMediaAssetRename = async (_asset: MediaAssetRef, _newStem: string) => {};
const noopMediaAssetDelete = async (_asset: MediaAssetRef) => {};
const noopSourceVideoDelete = async (_slug: string, _videoId: string) => {};
const noopSourceVideoDownloaded = async () => {};
const noopTextSelectionCreate = async (_payload: MineTextSelectionDragPayload, _tag: string) => {};
const noopOpenImagePreview = (_preview: ImagePreviewRequest) => {};

/// Collect every image of the element that `origin` belongs to, in reading order.
///
/// Read from the rendered element rather than from a prepared list: the body is
/// Markdown turned into DOM nodes, so document order *is* reading order, and no
/// separate index can be more authoritative than what the reader sees. Frames
/// without a loaded image are skipped — the viewer has nothing to show for them.
function collectElementImages(origin: HTMLElement | null): ImagePreviewSibling[] {
  const column = origin?.closest("[data-detail-article-column]");
  if (!column) return [];
  const found: ImagePreviewSibling[] = [];
  for (const frame of column.querySelectorAll<HTMLElement>("[data-media-asset-ref]")) {
    const mediaRef = frame.dataset.mediaAssetRef;
    const src = frame
      .querySelector("img:not([data-detail-preview-backing])")
      ?.getAttribute("src");
    if (mediaRef && src) found.push({ src, mediaRef, source: frame });
  }
  return found;
}

/// The viewer's request for the picture in the media frame `origin` stands in:
/// the one place a request gets where the picture opens out of and what opened
/// it (SPEC_MEDIA_ASSET_ACTIONS.md, «Движение просмотра изображения»). A click
/// with no press behind it (`detail` 0) came from a key.
function imagePreviewRequest(
  picture: Pick<ImagePreviewRequest, "src" | "mediaRef" | "siblings">,
  origin: HTMLElement,
  event: { detail: number },
): ImagePreviewRequest {
  return {
    ...picture,
    source: origin.closest<HTMLElement>("[data-detail-media-action-frame]"),
    openedBy: event.detail === 0 ? "keyboard" : "pointer",
  };
}

function getNodeLayoutWidth(node: HTMLElement): number {
  const measuredWidth = node.getBoundingClientRect().width;
  if (measuredWidth > 0) return measuredWidth;
  return window.innerWidth;
}

/** The open element's container width, `--element-content-pad` and the window's
 *  height (or the container's own below the rows over it, when the element
 *  is sized by its frame), kept current as the window and the edge rhythm
 *  change. The probe is the inset wide and the rows' cover tall. */
function useDetailLayoutMetrics(sizedBy: "window" | "frame") {
  const containerRef = useRef<HTMLDivElement>(null);
  const padProbeRef = useRef<HTMLDivElement>(null);
  const [metrics, setMetrics] = useState<
    { width: number; pad: number; viewportHeight: number } | null
  >(null);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const measure = () => {
      const probe = padProbeRef.current?.getBoundingClientRect();
      const pad = probe?.width ?? 0;
      // In the glass look the element reaches up under its window's header,
      // and the frame the person sees is the container below it
      // (SPEC_GLASS_ROW.md, СР3).
      const cover = probe?.height ?? 0;
      const next = {
        width: getNodeLayoutWidth(node),
        pad: pad > 0 ? pad : DETAIL_CONTENT_PAD_FALLBACK_PX,
        viewportHeight: sizedBy === "frame" ? Math.max(0, node.clientHeight - cover) : window.innerHeight,
      };
      setMetrics((current) => (
        current
        && current.width === next.width
        && current.pad === next.pad
        && current.viewportHeight === next.viewportHeight
          ? current
          : next
      ));
    };
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(node);
    if (padProbeRef.current) observer?.observe(padProbeRef.current);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [sizedBy]);

  return { containerRef, padProbeRef, metrics };
}

export function Detail({
  element,
  scrollAnchor = null,
  vaultPath,
  thumbsRootPath,
  isClosing = false,
  topChromeMode = "classic",
  onClose,
  tags,
  currentTag,
  onToggleTag,
  onCreateAndAssign,
  onRequestRename,
  onRequestDelete,
  onCreateMediaAssetElement = noopMediaAssetConnect,
  onCreateChannelAndMediaAssetElement = noopMediaAssetConnect,
  onRenameMediaAsset = noopMediaAssetRename,
  onRemoveMediaAssetFromElement = noopMediaAssetDelete,
  onDeleteMediaAsset = noopMediaAssetDelete,
  onDeleteSourceVideo = noopSourceVideoDelete,
  onSourceVideoDownloaded = noopSourceVideoDownloaded,
  onOpenImagePreview = noopOpenImagePreview,
  onOpenRelatedNote,
  onOpenAuthorFeed,
  onTextSelectionDrop,
  onCreateChannelAndTextSelectionElement = noopTextSelectionCreate,
  onTextSelectionDelete,
  sizedBy = "window",
  commandsActive: commandsActiveProp = true,
}: DetailProps) {
  // The page says whether this element is the open one; the element's window,
  // whose content stands still while it leaves, says it too.
  const openHere = useContext(OpenElementHereContext);
  const commandsActive = commandsActiveProp && openHere;
  const [fullElement, setFullElement] = useState<IndexedElement | null>(
    isIndexedElement(element) ? element : null,
  );
  // The element the reading mode's derivations read (SPEC_EDITING.md, Л14):
  // every element the note is read with, but not the elements of the editor's own
  // writes, which come on every keystroke while the editor holds the text.
  // The lead media, the content's kind and width and the article's own data
  // are derived from it, so a keystroke goes through none of the body.
  const [readingElement, setReadingElement] = useState<LightElement | IndexedElement>(element);
  const [topMenuRequestSequence, setTopMenuRequestSequence] = useState(0);
  const [topMenuOpen, setTopMenuOpen] = useState(false);
  const displayElement = fullElement ?? element;
  const currentElementSlugRef = useRef(element.slug);
  // In the element's window the window's place decides the layout and the
  // window narrows to the content it is told of (SPEC_ELEMENT_PEEK.md, О3,
  // О8); as the full page, and on the window's way to it, the element's own
  // width decides (О17, п. 5).
  const detailFrame = useDetailFrame();
  const framedAsFullPage = sizedBy === "frame" && detailFrame?.fullPage === true;
  const {
    containerRef: detailLayoutRef,
    padProbeRef: detailPadProbeRef,
    metrics: detailLayoutMetrics,
  } = useDetailLayoutMetrics(framedAsFullPage ? "window" : sizedBy);
  // The column is the width of the text for every element (Р1): text may
  // come under any medium at any moment, and the first letter moves nothing
  // (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ3, ОВ1).
  const contentWidth = DETAIL_CONTENT_MAX_WIDTH_PX;
  const frameLayout = sizedBy === "frame" && !framedAsFullPage ? detailFrame?.layout ?? null : null;
  const isStackedLayout = frameLayout !== null
    ? frameLayout === "stacked"
    : detailLayoutMetrics !== null
      && detailLayout(detailLayoutMetrics.width, detailLayoutMetrics.pad, contentWidth).mode === "stacked";
  const reportToFrame = sizedBy === "frame" ? detailFrame?.report : undefined;
  // Told once the frame's height is measured, the width follows it (Р7),
  // and again for every element the frame shows.
  const framePad = detailLayoutMetrics?.pad ?? null;
  const framedSlug = displayElement.slug;
  useLayoutEffect(() => {
    if (reportToFrame && framePad !== null) reportToFrame(contentWidth, framePad);
  }, [contentWidth, framePad, framedSlug, reportToFrame]);
  const layoutClasses = isStackedLayout
    ? DETAIL_STACKED_LAYOUT_CLASSES
    : DETAIL_RAIL_GRID_CLASSES;
  // Beside the panel the content's column is exactly its full width; the
  // spare room goes in equal parts to the two flexible tracks around it, so
  // the content stands centred between the sidebar and the panel.
  const layoutStyle: CSSProperties | undefined = isStackedLayout
    ? undefined
    : { gridTemplateColumns: detailRailGridTemplate(contentWidth) };
  // The column is a stack: the text, then the room under it (`TextEndArea`),
  // which beside the panel reaches the bottom of the view (ОЭ4).
  const articleColumnClasses = isStackedLayout
    ? "col-start-2 flex min-w-0 flex-col mx-auto w-full"
    : "col-start-2 flex min-w-0 flex-col";
  const stackedColumnStyle: CSSProperties | undefined = isStackedLayout
    ? { maxWidth: contentWidth }
    : undefined;

  useEffect(() => {
    setFullElement(isIndexedElement(element) ? element : null);
    setReadingElement(element);
  }, [element]);

  useEffect(() => {
    currentElementSlugRef.current = element.slug;
  }, [element.slug]);

  // The top bar fades in as Отклик one frame after it mounts; at Off, where
  // Отклик takes no time, it stands entered from its first frame
  // (SPEC_MOTION_LEVELS.md, В1, РД6).
  const [chromeEntered, setChromeEntered] = useState(() => roleMs("response", "enter") === 0);

  useEffect(() => {
    if (isClosing) {
      setChromeEntered(false);
      return;
    }
    if (roleMs("response", "enter") === 0) {
      setChromeEntered(true);
      return;
    }
    setChromeEntered(false);
    const frame = window.requestAnimationFrame(() => {
      setChromeEntered(true);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isClosing]);

  // The element's file, read whole: the feed's light element carries only the start
  // of its text. A read that fails is the tab's notice, which says when the
  // text shown is only that start (SPEC_DEEP_AUDIT.md, Н11, Е6.13).
  // In the element's window the whole file lands once the window rests, and the
  // window waits a moment for it before it starts (detailMotionGate.ts).
  const motionGate = useDetailMotionGate();
  const refreshFullElement = useCallback((slug: string, shown: LightElement | IndexedElement) => {
    void motionGate.track(getElement(slug)).then(
      (full) => {
        if (!full || currentElementSlugRef.current !== slug) {
          return;
        }
        motionGate.defer(() => {
          if (currentElementSlugRef.current !== slug) return;
          dismissActionFailure("read-element");
          setFullElement(full);
          setReadingElement(full);
        });
      },
      (error: unknown) => {
        if (currentElementSlugRef.current !== slug) return;
        reportActionError(
          "read-element",
          READ_ELEMENT_FAILED_TITLE,
          error,
          !isIndexedElement(shown) && mayBeLightBodyPreview(shown.body) ? ONLY_TEXT_BEGINNING_SHOWN : undefined,
        );
      },
    );
  }, [motionGate]);

  useEffect(() => {
    if (isIndexedElement(element)) return;
    refreshFullElement(element.slug, element);
  }, [element, refreshFullElement]);

  // A task box wrote the file: the element read anew carries the new body and
  // its hash (SPEC_READING_MODE.md, Ч12.3). A write that found the file
  // changed reads it again.
  const handleBodyWritten = useCallback((written: IndexedElement) => {
    if (currentElementSlugRef.current !== written.slug) return;
    setFullElement(written);
    setReadingElement(written);
  }, []);
  // The editor wrote its text: the element's fields follow it (the panel, the
  // chrome, Л3.7); the reading mode's derivations keep the element they read
  // (Л14), the editor holds the text.
  const handleEditedBodyWritten = useCallback((written: IndexedElement) => {
    if (currentElementSlugRef.current === written.slug) setFullElement(written);
  }, []);
  // A check of the reading surface turned the editor off: the element is the
  // reading mode's again.
  const editingSwitch = useContext(NoteEditingSwitch);
  useEffect(() => {
    if (!editingSwitch && fullElement) setReadingElement(fullElement);
  }, [editingSwitch, fullElement]);
  const handleBodyStale = useCallback(() => {
    refreshFullElement(element.slug, element);
  }, [element, refreshFullElement]);

  useEffect(() => {
    const handleVaultRefreshed = () => {
      refreshFullElement(element.slug, element);
    };
    window.addEventListener("vault-refreshed", handleVaultRefreshed);
    return () => {
      window.removeEventListener("vault-refreshed", handleVaultRefreshed);
    };
  }, [element, refreshFullElement]);

  const panelRef = useRef<HTMLDivElement>(null);

  // Escape closes the open element where it does not belong to something in it
  // or over it: the text and the fields keep it (the first Escape leaves the
  // text, Л16), a button or a row of the panel takes it back to the root (СК5,
  // СК10), a sidebar row holding the keyboard unfocuses (М5), a menu or the
  // image preview closes itself. One function for the key and the bottom bar's
  // `Close` (SPEC_KEYBOARD.md, «Доступность команд»). Arrow keys remain native
  // to the reading surface.
  const closeAction = useCallback((at: KeyboardPlace): CommandAct | null => {
    if (!commandsActive || at.sidebarHolds || escapeStaysWith(at.target)) return null;
    return (source) => onClose({ byKey: source === "key" });
  }, [commandsActive, onClose]);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.altKey || e.ctrlKey || e.key !== "Escape") return;
      closeAction(keyPlace(e))?.("key");
    };
    document.addEventListener("keydown", handler, true);
    return () => document.removeEventListener("keydown", handler, true);
  }, [closeAction]);
  const keyboardPlace = useKeyboardPlace();
  useBarCommands({ "close-element": offerOf(closeAction(keyboardPlace)) });

  // Escape the editor did not take for itself leaves the text: the element's root takes
  // the focus, with no caret, and the next Escape closes the element (SPEC_EDITING.md,
  // Л16). After the editor's own keys, which mark what they took; a table cell's first
  // Escape goes to the main editor that way. The caret leaves the text with the focus:
  // left there, WebKit keeps the arrows and the typing in the note (`releaseTextCaret`).
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.metaKey || e.altKey || e.ctrlKey) return;
      const root = panelRef.current;
      if (e.target instanceof Element && e.target.matches(".cm-content") && root?.contains(e.target)) {
        root.focus({ preventScroll: true });
        releaseTextCaret();
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);

  useEffect(() => {
    if (topChromeMode === "external") return;
    const handler = (event: KeyboardEvent) => {
      if (!isDetailCommandK(event)) return;
      if (shouldIgnoreDetailCommandK(event) && !topMenuOpen) return;
      event.preventDefault();
      event.stopPropagation();
      setTopMenuRequestSequence((current) => current + 1);
    };
    document.addEventListener("keydown", handler, true);
    return () => document.removeEventListener("keydown", handler, true);
  }, [topChromeMode, topMenuOpen]);

  // Auto-focus the panel so keyboard events work immediately
  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true });
  }, [element]);

  // The header and the dialog name the note's file, whatever the note holds
  // (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ7); the folder it sits in only in the
  // hint. Paths are relative to the space root.
  const filePath = `${displayElement.slug}.md`;
  const filename = filePath.slice(filePath.lastIndexOf("/") + 1);
  const formattedDate = new Date(displayElement.saved_at).toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

  return (
    <div
      className={cn(
        "absolute inset-0 z-10 outline-none",
        // Full page the element covers the feed with its own surface, under
        // the rows too, and takes the press itself (SPEC_ELEMENT_PEEK.md,
        // О17). In its window, and on the window's way to the full page, it
        // lies on the window's surface, the same colour, which is also what
        // lies under the window's header: a fill of its own there would be a
        // second edge under the window's rounded corners (SPEC_GLASS_ROW.md,
        // СР3).
        isClosing
          ? "pointer-events-none bg-transparent"
          : sizedBy === "window"
            ? "bg-background"
            : detailFrame?.ownSurface === true && "pointer-events-auto bg-background",
        "flex flex-col",
      )}
      style={sizedBy === "frame" && !framedAsFullPage && detailLayoutMetrics
        ? detailMediaMaxHeightStyle(detailLayoutMetrics.viewportHeight)
        : DETAIL_ROOT_STYLE}
      role="dialog"
      aria-modal="false"
      aria-label={filename}
      data-detail-root
    >
      {topChromeMode === "classic" && (
        <ChromeRow as="header" separator="bottom"
          separatorProps={{ className: "detail-top-bar-line-enter", "data-entered": chromeEntered ? "true" : "false" }}
          data-entered={chromeEntered ? "true" : "false"}
          className={cn(
            "detail-top-bar-enter gap-1 pl-[var(--chrome-edge-pad)]",
            "bg-accent",
          )}
          data-detail-top-menu="classic"
        >
          <div
            // The element's name is not dragged: a double click renames the
            // element (05.10.2026).
            onDoubleClick={() => onRequestRename(displayElement)}
            className="min-w-0 flex-1 select-none truncate font-mono text-sm text-muted-foreground"
            data-detail-element-name
            title={filePath}
          >
            {filename}
          </div>
          <ChromeActions>
          <ElementMoreMenu
            element={displayElement}
            vaultPath={vaultPath}
            tags={tags}
            currentTag={currentTag}
            onToggleTag={onToggleTag}
            onCreateAndAssign={onCreateAndAssign}
            onRequestRename={onRequestRename}
            onRequestDelete={onRequestDelete}
            triggerVariant="chrome"
            openRequestSequence={topMenuRequestSequence}
            onOpenChange={setTopMenuOpen}
            // As in the element's window: no tooltip brought up by a focus the
            // closing menu gives back after a press (12.11.2026).
            onCloseAutoFocus={noFocusBackAfterPress}
          />
          <ChromeCloseButton label="Close" onClick={() => onClose()} />
          </ChromeActions>
        </ChromeRow>
      )}
      <div
        ref={detailLayoutRef}
        className={cn(
          "relative min-h-0 flex-1",
          isClosing && "opacity-0",
        )}
        data-detail-layout-mode={isStackedLayout ? "stacked" : "rail"}
        data-detail-content-width={contentWidth}
      >
        {/* Measures `--element-content-pad` for the stacking rule and the
            rows' cover for the frame's height. */}
        <div
          ref={detailPadProbeRef}
          aria-hidden="true"
          className="pointer-events-none invisible absolute top-0 left-0 w-[var(--element-content-pad)]"
          style={DETAIL_COVER_PROBE_STYLE}
          data-detail-pad-probe
        />
        {/* Layer 1: Scrollable content + invisible spacer */}
        <div
          ref={panelRef}
          tabIndex={-1}
          className="h-full w-full overflow-y-auto outline-none"
          style={DETAIL_SCROLL_STYLE}
          data-detail-scroll
        >
          <div
            // Stacked, the panel's band carries the bottom space, so its
            // fill reaches the element's bottom.
            className={cn(layoutClasses, !isStackedLayout && cn(DETAIL_BOTTOM_PAD_CLASS, "min-h-full"))}
            style={layoutStyle}
            data-detail-layout-grid="scroll"
          >
            <div className={articleColumnClasses} style={stackedColumnStyle} data-detail-article-column>
              <DetailElementContent
                element={element}
                fullElement={fullElement}
                scrollAnchor={scrollAnchor}
                vaultPath={vaultPath}
                thumbsRootPath={thumbsRootPath}
                tags={tags}
                currentTag={currentTag}
                onCreateMediaAssetElement={onCreateMediaAssetElement}
                onCreateChannelAndMediaAssetElement={onCreateChannelAndMediaAssetElement}
                onRenameMediaAsset={onRenameMediaAsset}
                onRemoveMediaAssetFromElement={onRemoveMediaAssetFromElement}
                onDeleteMediaAsset={onDeleteMediaAsset}
                onDeleteSourceVideo={onDeleteSourceVideo}
                onSourceVideoDownloaded={onSourceVideoDownloaded}
                onOpenImagePreview={onOpenImagePreview}
                onOpenRelatedNote={onOpenRelatedNote}
                onTextSelectionDrop={onTextSelectionDrop}
                onCreateChannelAndTextSelectionElement={onCreateChannelAndTextSelectionElement}
                onTextSelectionDelete={onTextSelectionDelete}
                readingElement={readingElement}
                onBodyWritten={handleBodyWritten}
                onEditedBodyWritten={handleEditedBodyWritten}
                onBodyStale={handleBodyStale}
              />
            </div>
            {isStackedLayout ? (
              // The panel's boxes under the content, centred and no wider
              // than the reading column, whatever the content's width; in a
              // narrower window across the width between the insets (Р4).
              // Its band runs the element's width under a line, an inset on
              // either side of the line, the sidebar's fill under it, as
              // the panel's column beside the content (Р4; user's decision of
              // 24.10.2026).
              <div
                className={cn(
                  "col-span-full mt-[var(--element-content-pad)] border-t border-border px-[var(--element-content-pad)] pt-[var(--element-content-pad)]",
                  DETAIL_BOTTOM_PAD_CLASS,
                  "bg-sidebar",
                )}
                data-detail-stacked-metadata-row
              >
                <div className="mx-auto w-full min-w-0" style={DETAIL_STACKED_PANEL_STYLE} data-detail-stacked-panel>
                <MetadataPanel
                  element={element}
                  fullElement={fullElement}
                  formattedDate={formattedDate}
                  vaultPath={vaultPath}
                  thumbsRootPath={thumbsRootPath}
                  tags={tags}
                  currentTag={currentTag}
                  onToggleTag={onToggleTag}
                  onCreateAndAssign={onCreateAndAssign}
                  onRequestRename={onRequestRename}
                  onRequestDelete={onRequestDelete}
                  onOpenRelatedNote={onOpenRelatedNote}
                  onOpenAuthorFeed={onOpenAuthorFeed}
                  commandsActive={commandsActive}
                />
                </div>
              </div>
            ) : (
              <div
                className="col-start-4 min-w-0"
                aria-hidden="true"
                data-detail-metadata-spacer
              />
            )}
          </div>
        </div>

        {!isStackedLayout && (
          /* Layer 2: the panel, fixed while the content scrolls, with its own
             scroll when its sections are taller than the open element (Р8). Above
             the scrolled content. */
          <div
            className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
            data-detail-fixed-metadata-layer
          >
            <div
              className={DETAIL_PANEL_LAYER_GRID_CLASSES}
              // The panel's column, its fill and its line stand below the
              // rows; only its scroll passes under them (SPEC_GLASS_ROW.md,
              // СР3).
              style={{ ...layoutStyle, paddingTop: TOP_ROW_COVER }}
              data-detail-layout-grid="metadata"
            >
              <div className="col-start-2 min-w-0" />
              <div
                className={cn(
                  // The line before the panel, an inset on either side, the
                  // sidebar's fill (Р2).
                  "relative col-start-4 flex min-w-0 flex-col border-l border-border bg-sidebar px-[var(--element-content-pad)]",
                )}
                data-detail-panel-column
              >
                {/* As tall as its sections and insets, up to the open element's
                    height; under a short panel the content scrolls as
                    before. */}
                <div
                  className="pointer-events-auto min-h-0 overflow-y-auto overflow-x-hidden"
                  style={DETAIL_PANEL_SCROLL_STYLE}
                  data-metadata-scroll
                >
                  <div className={cn("pt-[var(--element-content-pad)]", DETAIL_BOTTOM_PAD_CLASS)}>
                    <MetadataPanel
                      element={element}
                      fullElement={fullElement}
                      formattedDate={formattedDate}
                      vaultPath={vaultPath}
                      thumbsRootPath={thumbsRootPath}
                      tags={tags}
                      currentTag={currentTag}
                      onToggleTag={onToggleTag}
                      onCreateAndAssign={onCreateAndAssign}
                      onRequestRename={onRequestRename}
                      onRequestDelete={onRequestDelete}
                      onOpenRelatedNote={onOpenRelatedNote}
                      onOpenAuthorFeed={onOpenAuthorFeed}
                      commandsActive={commandsActive}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Metadata panel ─────────────────────────────────────────────────────────

interface MetadataPanelProps {
  element: LightElement | IndexedElement;
  fullElement: IndexedElement | null;
  formattedDate: string;
  vaultPath: string;
  thumbsRootPath?: string;
  tags: TagCount[];
  currentTag?: string;
  onToggleTag: (slug: string, tag: string, hasTag: boolean) => void;
  onCreateAndAssign: (tag: string, elementSlug: string) => void;
  onRequestRename: (element: LightElement | IndexedElement) => void;
  onRequestDelete: (slug: string) => void;
  onOpenRelatedNote: (slug: string, place?: OpenPlace) => void;
  onOpenAuthorFeed?: (author: string, place?: OpenPlace) => void;
  commandsActive: boolean;
}

/** The open element's panel the rows' preview window stands beside: its column,
 *  or the stacked panel under the content. */
function detailPanelBox(sections: HTMLElement | null): DOMRect | null {
  const panel = sections?.closest("[data-detail-panel-column]") ?? sections?.closest("[data-detail-stacked-panel]");
  return panel?.getBoundingClientRect() ?? null;
}

function MetadataPanel({
  element,
  fullElement,
  formattedDate,
  vaultPath,
  thumbsRootPath,
  tags,
  currentTag,
  onToggleTag,
  onCreateAndAssign,
  onRequestRename,
  onRequestDelete,
  onOpenRelatedNote,
  onOpenAuthorFeed,
  commandsActive,
}: MetadataPanelProps) {
  const panelSectionsRef = useRef<HTMLDivElement | null>(null);
  // The pointer's speed over the panel's rows, for their preview window.
  const rowPointer = useHoverIntent();
  // The one preview window over the rows, as the sidebar's (С7.11).
  const rowPreview = useHoverPreviewWindow<HoverPreviewNodeTarget, LightElement | IndexedElement>({
    intent: rowPointer,
    readElement: getElement,
    place: hoverPreviewBesidePanel(() => detailPanelBox(panelSectionsRef.current), "before"),
    // No room beside the panel inside the window, as in the stacked element of
    // a narrow window: the window stands outside (SPEC_OUTSIDE_WINDOW.md, ПН2).
    outside: hoverPreviewOutsideBesidePanel({
      panel: () => detailPanelBox(panelSectionsRef.current),
      side: "before",
      look: () => outsideLook(vaultPath, resolvedThumbsRoot),
      content: (element) => outsideElementContent(element),
    }),
  });
  // A row's menu holds the panel: no preview while it is open (С7.8).
  const rowMenuOpenRef = useRef(false);
  // Rows that arrive under a resting pointer stay silent until it moves (С7.5).
  const [restingPointer] = useState(() => new RestingPointer());
  // The row the pointer is on, by row identity: a note linked twice is two
  // rows, one element in two lists too.
  const [pointerRowKey, setPointerRowKey] = useState<string | null>(null);
  const displayElement = fullElement ?? element;
  const indexWarning = getIndexWarning(displayElement);
  const relatedNotes = useMemo(
    () =>
      isIndexedElement(displayElement) && Array.isArray(displayElement.related_notes)
        ? displayElement.related_notes
        : [],
    [displayElement],
  );
  const relatedNotesKey = relatedNotes.join("\u0000");
  // The association sections never repeat a Related note; they wait for the
  // full element, which knows its Related notes (SPEC_ELEMENT_ASSOCIATIONS.md).
  const associationExclusions = useMemo(
    () => (isIndexedElement(displayElement) ? relatedNotes.map(baseRelatedNoteSlug) : null),
    [displayElement, relatedNotes],
  );
  const associationGroups = useElementAssociations(displayElement.slug, associationExclusions);
  const resolvedThumbsRoot = thumbsRootPath ?? fallbackThumbsRoot(vaultPath);
  const [relatedNoteElements, setRelatedNoteElements] = useState<Map<string, IndexedElement | null> | null>(null);
  const motionGate = useDetailMotionGate();

  useEffect(() => {
    if (relatedNotes.length === 0) {
      setRelatedNoteElements(null);
      return;
    }
    let cancelled = false;
    setRelatedNoteElements(null);
    void Promise.all(
      relatedNotes.map(async (slug) => {
        const baseSlug = baseRelatedNoteSlug(slug);
        return { slug: baseSlug, element: await getElement(baseSlug) };
      }),
    ).then((results) => {
      motionGate.defer(() => {
        if (cancelled) return;
        setRelatedNoteElements(
          new Map(results.map(({ slug, element }) => [slug, element])),
        );
      });
    });
    return () => {
      cancelled = true;
    };
  }, [motionGate, relatedNotes, relatedNotesKey]);

  // A row's plate and commands answer the pointer's own movement, not what the
  // browser reports when content changes under it.
  const enterPanelRow = useCallback((rowKey: string) => {
    if (restingPointer.lastReportStepped()) setPointerRowKey(rowKey);
  }, [restingPointer]);

  const leavePanelRow = useCallback((rowKey: string) => {
    setPointerRowKey((current) => (current === rowKey ? null : current));
  }, []);

  const quietPanelRows = useCallback(() => {
    restingPointer.displace();
    rowPointer.displace();
    setPointerRowKey(null);
  }, [restingPointer, rowPointer]);

  // The keys between the text and these rows (SPEC_KEYBOARD.md, СК1–СК9).
  const rowKeys = useDetailPanelRowKeys(panelSectionsRef, commandsActive);

  const rowMenuOpenChange = useCallback((open: boolean) => {
    rowMenuOpenRef.current = open;
    rowPointer.suspend("menu", open);
    if (open) rowPreview.dismiss();
  }, [rowPointer, rowPreview]);

  // What the rows stand on: the open element, whether it is read in full (its
  // metadata above the rows), and each row with whether its element has arrived.
  // A removed row reports no leave, so any change lets go here, before paint.
  const panelRowsKey = useMemo(() => [
    displayElement.slug,
    isIndexedElement(displayElement),
    ...relatedNotes.map((note) => `${note}:${relatedNoteElements?.get(baseRelatedNoteSlug(note)) ? 1 : 0}`),
    ...associationGroups.flatMap((group) => [group.kind, ...group.elements.map((associated) => associated.slug)]),
  ].join("\u0000"), [associationGroups, displayElement, relatedNoteElements, relatedNotes]);

  useLayoutEffect(() => {
    quietPanelRows();
    rowPreview.dismiss();
  }, [panelRowsKey, quietPanelRows, rowPreview]);

  // A scroll of the panel or of the page that holds it slides the rows too.
  useEffect(() => {
    const onScroll = (event: Event) => {
      const sections = panelSectionsRef.current;
      if (!sections || !(event.target instanceof Node) || !event.target.contains(sections)) return;
      quietPanelRows();
      rowPreview.leave();
    };
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", onScroll, { capture: true });
  }, [quietPanelRows, rowPreview]);

  const panelRowProps: PanelRowsProps = {
    resolvedThumbsRoot,
    vaultPath,
    tags,
    currentTag,
    onToggleTag,
    onCreateAndAssign,
    onRequestRename,
    onRequestDelete,
    onOpenRow: onOpenRelatedNote,
    pointerRowKey,
    onRowPointerEnter: enterPanelRow,
    onRowPointerLeave: leavePanelRow,
    onRowMenuOpenChange: rowMenuOpenChange,
    keyboardRowKey: rowKeys.focusedRowKey,
    rowMenuRequest: rowKeys.menuRequest,
    onRowMenuClosed: rowKeys.rowMenuClosed,
  };

  return (
    <>
      <HoverPreviewWindowLayer
        controller={rowPreview}
        vaultPath={vaultPath}
        thumbsRootPath={resolvedThumbsRoot}
        attribute="data-related-note-hover-preview"
      />
      <div className="min-w-0 overflow-x-hidden">
        {ARTICLE_AUDIO_ENABLED && (
          <ArticleAudioControls
            slug={displayElement.slug}
            elementKind={displayElement.element_kind}
            url={displayElement.url}
          />
        )}

        <div
          ref={panelSectionsRef}
          // The boxes stand the shell's interval apart, as the element's insets
          // do; Display's Spacing is the feed's alone (user's decision of
          // 15.11.2026).
          className="flex min-w-0 flex-col gap-[var(--shell-rhythm)]"
          // In the capture phase, so a row answering this step reads this step.
          onPointerMoveCapture={(event) => {
            const stepped = restingPointer.move(event.clientX, event.clientY);
            rowPointer.move(null, event.clientX, event.clientY);
            if (!stepped || rowMenuOpenRef.current) return;
            const row = event.target instanceof Element
              ? event.target.closest<HTMLElement>("[data-panel-row-key]")
              : null;
            rowPreview.pointer(
              row ? { key: row.dataset.panelRowKey!, slug: row.dataset.panelRowSlug!, node: row } : null,
            );
          }}
          onPointerLeave={() => {
            restingPointer.leave();
            rowPointer.leave();
            rowPreview.leave();
          }}
          data-metadata-sections
        >
          <DetailPanelSection data-detail-metadata-panel>
            {/* 8 px off the frame across, like the feed element's text (user's
                decision of 08.10.2026): the section's 4 and this 4. */}
            <div className="px-surface" data-detail-metadata-panel-content>
              <MetadataTable>
                {displayElement.width != null && displayElement.height != null && (
                  <MetadataField
                    label="Resolution"
                    value={`${displayElement.width} \u00d7 ${displayElement.height}`}
                  />
                )}
                <MetadataField label="Date" value={formattedDate} />

                {indexWarning && (
                  <MetadataField
                    label="Warning"
                    value={formatIndexWarning(indexWarning)}
                    mode="wrap"
                  />
                )}

                {displayElement.url && isSafeUrl(displayElement.url) && (
                  <MetadataRow label="Source">
                    <MetadataLinkValue
                      value={domainFromUrl(displayElement.url)}
                      onClick={() => openLinkInBrowser(displayElement.url!)}
                    />
                  </MetadataRow>
                )}

                {displayElement.author && (
                  <MetadataField label="Author" value={displayElement.author} />
                )}
              </MetadataTable>
            </div>

            <DetailActionRow
              element={displayElement}
              tags={tags}
              currentTag={currentTag}
              onToggleTag={onToggleTag}
              onCreateAndAssign={onCreateAndAssign}
            />
          </DetailPanelSection>

          {relatedNotes.length > 0 && (
            <RelatedNotesSection
              relatedNotes={relatedNotes}
              relatedNoteElements={relatedNoteElements}
              {...panelRowProps}
            />
          )}
          {associationGroups.map((group) => (
            <ElementAssociationSection
              key={group.kind}
              group={group}
              onOpenAuthorFeed={onOpenAuthorFeed}
              {...panelRowProps}
            />
          ))}
        </div>
      </div>
    </>
  );
}

const DELETE_MEDIA_CONNECTED_ELEMENTS_VISIBLE_COUNT = 5;
const DELETE_MEDIA_CONNECTED_ELEMENTS_MAX_HEIGHT_PX =
  DELETE_MEDIA_CONNECTED_ELEMENTS_VISIBLE_COUNT * ELEMENT_REFERENCE_ROW_ESTIMATED_HEIGHT_PX
  + (DELETE_MEDIA_CONNECTED_ELEMENTS_VISIBLE_COUNT - 1) * ELEMENT_REFERENCE_ROW_GAP_PX;

type MetadataValueMode = "truncate" | "wrap";

/**
 * A section of the open element's panel: the metadata with its buttons, the
 * Related notes, the association sections. The section's surface, the level of
 * the second chrome row, in both themes (user's decision of 06.10.2026).
 * Its plates (row lights, buttons) stand the surface's inset off the frame,
 * and what has no plate under it stands the plate's inset further in
 * (DESIGN_SYSTEM.md, «Система отступов поверхностей»).
 */
function DetailPanelSection({ className, style, ...props }: HTMLAttributes<HTMLElement>) {
  return (
    <section
      className={cn("overflow-hidden rounded-[var(--radius-element)] border border-border bg-card p-surface", className)}
      style={{ minWidth: DETAIL_METADATA_PANEL_MIN_WIDTH_PX, ...style }}
      data-detail-panel-section
      {...props}
    />
  );
}

function MetadataTable({ children }: { children: ReactNode }) {
  return (
    <div
      className="w-full"
      data-metadata-table
    >
      {children}
    </div>
  );
}

function MetadataField({
  label,
  value,
  mode = "truncate",
}: {
  label: string;
  value: string;
  mode?: MetadataValueMode;
}) {
  return (
    <MetadataRow label={label}>
      <MetadataTextValue value={value} mode={mode} />
    </MetadataRow>
  );
}

function MetadataTextValue({
  value,
  mode,
}: {
  value: string;
  mode: MetadataValueMode;
}) {
  const className = cn(
    METADATA_VALUE_BASE_CLASSES,
    mode === "truncate" ? "truncate" : "break-words [overflow-wrap:anywhere]",
  );

  return (
    <div className={className} title={mode === "truncate" ? value : undefined}>
      {value}
    </div>
  );
}

function DetailActionRow({
  element,
  tags,
  currentTag,
  onToggleTag,
  onCreateAndAssign,
}: {
  element: LightElement | IndexedElement;
  tags: TagCount[];
  currentTag?: string;
  onToggleTag: (slug: string, tag: string, hasTag: boolean) => void;
  onCreateAndAssign: (tag: string, elementSlug: string) => void;
}) {
  return (
    // Buttons standing on the box, not in a row, keep 8 px off its edge like
    // the feed element's and the chrome's buttons (user's decision of
    // 08.10.2026): the box's 4 plus their own 4. Still 4 apart and 4 under
    // the last row.
    <div className="m-surface flex min-w-0 items-center gap-surface" data-detail-action-row>
      {element.url && isSafeUrl(element.url) && (
        <Button
          type="button"
          variant="default"
          size="default"
          // Opens the browser, so it carries the pointing hand; every other
          // control in this bar acts inside Mine and keeps the arrow.
          className="min-w-0 flex-1 cursor-pointer"
          onClick={() => openLinkInBrowser(element.url!)}
        >
          Source
          <ExternalLink className="size-[13px]" />
        </Button>
      )}

      {/* The element's collections: the picker the feed element's plus opens, the
          element's collections ticked as the element knows them and then as its
          file says (`useElementMembership`), in the menu panel when the menu
          mode is `window` (SPEC_MENU_WINDOW.md, А6). */}
      <ElementConnectMenu
        element={element}
        tags={tags}
        currentTag={currentTag}
        onToggleTag={onToggleTag}
        onCreateAndAssign={onCreateAndAssign}
      >
        <Button
          type="button"
          variant="default"
          size="default"
          className="min-w-0 flex-1"
        >
          Connect
          <Plus className="size-[13px]" />
        </Button>
      </ElementConnectMenu>
    </div>
  );
}

/** What every row list of the panel needs from the open element. */
interface PanelRowsProps {
  resolvedThumbsRoot: string;
  vaultPath: string;
  tags: TagCount[];
  currentTag?: string;
  onToggleTag: (slug: string, tag: string, hasTag: boolean) => void;
  onCreateAndAssign: (tag: string, elementSlug: string) => void;
  onRequestRename: (element: LightElement | IndexedElement) => void;
  onRequestDelete: (slug: string) => void;
  /** Opens the element of a row. */
  onOpenRow: (slug: string, place: OpenPlace) => void;
  /** The row the pointer is on, across all the panel's lists. */
  pointerRowKey: string | null;
  /** The pointer moved on a row it is not yet on. */
  onRowPointerEnter: (rowKey: string) => void;
  onRowPointerLeave: (rowKey: string) => void;
  onRowMenuOpenChange: (open: boolean) => void;
  /** The row whose item holds the keyboard's focus (SPEC_KEYBOARD.md, СК5). */
  keyboardRowKey: string | null;
  /** The row ⌘K asked a menu of (СК5). */
  rowMenuRequest: PanelRowMenuRequest | null;
  /** A row's menu closed. */
  onRowMenuClosed: (rowKey: string) => void;
}

/** One row of a panel list: the slug it opens and its element, `null` while the
 *  element is not read or when the link names no element. */
interface PanelRow {
  slug: string;
  element: LightElement | IndexedElement | null;
}

/**
 * The rows of a section of the panel: the search's own rows (`ElementRow`, user's
 * decision of 07.10.2026), shared by Related notes and the association
 * sections. Under the pointer a row lights up and shows the element's commands
 * (Connect, Source, More) at its right end, as a search result does; a press
 * elsewhere on the row opens the element. Row keys carry `listKey`, so one element
 * in two lists is two rows for the pointer, the menu and the preview.
 */
function PanelElementRows({
  listKey,
  rows,
  kind,
  resolvedThumbsRoot,
  vaultPath,
  tags,
  currentTag,
  onToggleTag,
  onCreateAndAssign,
  onRequestRename,
  onRequestDelete,
  onOpenRow,
  pointerRowKey,
  onRowPointerEnter,
  onRowPointerLeave,
  onRowMenuOpenChange,
  keyboardRowKey,
  rowMenuRequest,
  onRowMenuClosed,
}: PanelRowsProps & {
  listKey: string;
  rows: readonly PanelRow[];
  /** Which list this is, named by its data attributes for tests. */
  kind: "related" | "association";
}) {
  const related = kind === "related";
  // The row whose menu is open holds its commands and its light; the
  // pointer on its way to the menu moves nothing (SPEC_ELEMENT_STATES.md, С7.8).
  const [menuRowKey, setMenuRowKey] = useState<string | null>(null);

  // A closed row menu gives focus back to the page, not to its hidden
  // button: the open element's own keys keep working. A menu ⌘K opened gives
  // it back to its row (SPEC_KEYBOARD.md, СК5).
  const menuClosedOn = useCallback((rowKey: string) => (event: Event) => {
    event.preventDefault();
    onRowMenuClosed(rowKey);
  }, [onRowMenuClosed]);

  return (
    // Rows flush one under the other; the section's own inset keeps their
    // light off the frame.
    <div
      className="flex w-full min-w-0 flex-col"
      data-related-notes-list={related ? "" : undefined}
      data-element-association-list={related ? undefined : ""}
    >
      {rows.map(({ slug, element }, index) => {
        const rowKey = `${listKey}:${index}:${slug}`;

        if (!element) {
          // Still loading, or a link to a note that is gone: the name
          // alone, dimmed, nothing to open.
          return (
            <ElementRow
              key={rowKey}
              row={deriveSearchResultRow({ slug, preview_text: null })}
              preview={null}
              active={false}
              item={{ as: "static" }}
              data-related-note-item={related ? "placeholder" : undefined}
              data-element-association-item={related ? undefined : "placeholder"}
            />
          );
        }

        const holdsMenu = menuRowKey === rowKey;
        const actionsShown = holdsMenu || (menuRowKey === null && pointerRowKey === rowKey);
        return (
          <ElementRow
            key={rowKey}
            row={deriveSearchResultRow(element)}
            preview={isIndexedElement(element)
              ? microPreviewFromIndexedElement(element, resolvedThumbsRoot)
              : microPreviewFromLightElement(element, resolvedThumbsRoot)}
            active={actionsShown}
            actionsReservePx={actionsShown ? elementRowActionsReservePx(element) : 0}
            onPointerMove={() => {
              if (menuRowKey === null && pointerRowKey !== rowKey) onRowPointerEnter(rowKey);
            }}
            onPointerLeave={() => onRowPointerLeave(rowKey)}
            onPointerDown={(event) => {
              event.stopPropagation();
            }}
            item={{
              as: "button",
              props: {
                onClick: (event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  // ⌘ opens the row's element in a new tab, ⇧⌘ in a new
                  // window (В82).
                  onOpenRow(slug, openPlaceOf(event));
                },
              },
            }}
            // The keyboard's row holds its hidden commands too: ⌘K opens
            // its menu from its `⋯` (СК5).
            actions={(actionsShown || pointerRowKey === rowKey || keyboardRowKey === rowKey) && (
              <ElementRowActions
                element={element}
                vaultPath={vaultPath}
                tags={tags}
                currentTag={currentTag}
                visible={actionsShown}
                moreMenuRequestSequence={rowMenuRequest?.rowKey === rowKey ? rowMenuRequest.sequence : 0}
                onToggleTag={onToggleTag}
                onCreateAndAssign={onCreateAndAssign}
                onRequestRename={onRequestRename}
                onRequestDelete={onRequestDelete}
                onMenuOpenChange={(_slug, open) => {
                  setMenuRowKey((current) => (open ? rowKey : current === rowKey ? null : current));
                  onRowMenuOpenChange(open);
                }}
                onMenuCloseAutoFocus={menuClosedOn(rowKey)}
              />
            )}
            data-panel-row-key={rowKey}
            data-panel-row-slug={slug}
            data-related-note-item={related ? "button" : undefined}
            data-element-association-item={related ? undefined : "button"}
          />
        );
      })}
    </div>
  );
}

/**
 * The heading of a section of the panel: a row of the section at its top, the
 * text 8 px off the frame across like the feed element's text and the metadata
 * labels (user's decision of 08.10.2026), over the rows' thumbnails.
 */
const PANEL_SECTION_HEADING_CLASSES = "flex h-row min-w-0 items-center px-surface";

/**
 * The open element's Related notes in a section of the panel, like the metadata
 * above it: the label inside, then the panel's rows.
 */
function RelatedNotesSection({
  relatedNotes,
  relatedNoteElements,
  ...rowProps
}: PanelRowsProps & {
  relatedNotes: string[];
  relatedNoteElements: Map<string, IndexedElement | null> | null;
}) {
  const rows = relatedNotes.map((note) => {
    const slug = baseRelatedNoteSlug(note);
    return { slug, element: relatedNoteElements?.get(slug) ?? null };
  });
  return (
    <DetailPanelSection data-related-notes-element>
      <div className={cn(METADATA_LABEL_CLASSES, PANEL_SECTION_HEADING_CLASSES)}>Related notes</div>
      <PanelElementRows
        listKey="related"
        rows={rows}
        kind="related"
        {...rowProps}
      />
    </DetailPanelSection>
  );
}

/**
 * One association section of the open element (SPEC_ELEMENT_ASSOCIATIONS.md): the
 * same section of the panel as Related notes, its heading inside, then every
 * row of the group. The author heading opens the author's feed.
 */
function ElementAssociationSection({
  group,
  onOpenAuthorFeed,
  ...rowProps
}: PanelRowsProps & {
  group: ElementAssociationGroup;
  onOpenAuthorFeed?: (author: string, place?: OpenPlace) => void;
}) {
  const heading = associationHeading(group);
  // ⌘ opens the author's feed in a new tab, ⇧⌘ in a new window (В82).
  const openFeed = group.kind === "author" && onOpenAuthorFeed
    ? (event: { metaKey: boolean; shiftKey: boolean }) => onOpenAuthorFeed(group.label, openPlaceOf(event))
    : null;
  return (
    <DetailPanelSection aria-label={heading} data-element-association-section={group.kind}>
      <div className={PANEL_SECTION_HEADING_CLASSES}>
        {openFeed ? (
          // A label that acts, like the metadata's Source value: no face of
          // its own, underlined under the pointer, the arrow cursor of an
          // action inside Mine.
          <button
            type="button"
            onClick={openFeed}
            title={authorFeedHint(group.label)}
            className={cn(METADATA_LABEL_CLASSES, "min-w-0 truncate text-left hover:underline")}
            data-element-association-heading=""
          >
            {heading}
          </button>
        ) : (
          <div
            className={cn(METADATA_LABEL_CLASSES, "min-w-0 truncate")}
            title={heading}
            data-element-association-heading=""
          >
            {heading}
          </div>
        )}
      </div>
      <PanelElementRows
        listKey={group.kind}
        rows={group.elements.map((element) => ({ slug: element.slug, element }))}
        kind="association"
        {...rowProps}
      />
    </DetailPanelSection>
  );
}

/**
 * Elements that reference a media file, in its delete confirmation: compact
 * element-reference rows that open the element.
 */
function ElementReferenceList({
  references,
  referenceElements,
  fallbackLabels,
  resolvedThumbsRoot,
  onOpenReference,
  referenceRowRefs,
  onReferencePreviewEnter,
  onReferencePreviewLeave,
  referencePointer,
}: {
  references: string[];
  referenceElements: Map<string, IndexedElement | null> | null;
  fallbackLabels: Map<string, string>;
  resolvedThumbsRoot: string;
  onOpenReference: (slug: string) => void;
  referenceRowRefs: { current: Map<string, HTMLElement> };
  onReferencePreviewEnter: (note: HoveredRelatedNote) => void;
  onReferencePreviewLeave: () => void;
  /** The pointer's speed over the rows, for the preview's resting pointer. */
  referencePointer: HoverIntentHandle;
}) {
  return (
    <div
      className="flex w-full min-w-0 flex-col gap-1"
      onPointerMove={(event) => referencePointer.move(null, event.clientX, event.clientY)}
      onPointerLeave={() => referencePointer.leave()}
      data-element-reference-list
    >
      {references.map((slug, index) => {
        const baseSlug = baseRelatedNoteSlug(slug);
        const rowKey = `${index}:${slug}`;
        const referenceElement = referenceElements?.get(baseSlug) ?? null;
        const rowLabel = referenceElement
          ? getFallbackLabel(referenceElement)
          : fallbackLabels.get(baseSlug) ?? baseSlug;

        if (!referenceElement) {
          return (
            <ElementReferenceRow
              key={slug}
              label={rowLabel}
              preview={null}
              className="text-muted-foreground"
              data-element-reference-item="placeholder"
            />
          );
        }

        return (
          <ElementReferenceButton
            key={rowKey}
            label={rowLabel}
            preview={microPreviewFromIndexedElement(referenceElement, resolvedThumbsRoot)}
            onPointerDown={(event) => {
              event.stopPropagation();
            }}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onOpenReference(baseSlug);
            }}
            className="text-muted-foreground"
            ref={(node) => {
              if (node) {
                referenceRowRefs.current.set(rowKey, node);
              } else {
                referenceRowRefs.current.delete(rowKey);
              }
            }}
            onMouseEnter={() => onReferencePreviewEnter({ rowKey, slug: baseSlug })}
            onMouseLeave={onReferencePreviewLeave}
            data-element-reference-item="button"
          />
        );
      })}
    </div>
  );
}

function getIndexWarning(element: LightElement | IndexedElement): string | null {
  return "index_warning" in element ? element.index_warning ?? null : null;
}

function baseRelatedNoteSlug(target: string): string {
  return target.split("#", 1)[0] ?? target;
}

/**
 * Where a row's element preview may stand: the open element's own area. Beyond it
 * the sidebar and the window's chrome cover the preview. A row outside an
 * open element (a dialog over the window) has the whole window.
 */
export function hoverPreviewBounds(anchor: Element): HoverPreviewBounds {
  const area = anchor.closest("[data-detail-root]");
  if (area) {
    const rect = area.getBoundingClientRect();
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  }
  return { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
}

/**
 * Beside the row when the area has room on its right, else on its left. A
 * row as wide as the area (the stacked view) has room on neither side: the
 * preview then stands under the row, or over it when there is no room below,
 * its right edge on the row's right edge. The preview never leaves the area.
 */
export function computeHoverPreviewPosition(
  triggerRect: Pick<DOMRect, "left" | "right" | "top" | "bottom">,
  previewHeight: number,
  bounds: HoverPreviewBounds,
): HoverPreviewPosition {
  const minLeft = bounds.left + HOVER_PREVIEW_VIEWPORT_MARGIN;
  const maxRight = bounds.right - HOVER_PREVIEW_VIEWPORT_MARGIN;
  const minTop = bounds.top + HOVER_PREVIEW_VIEWPORT_MARGIN;
  const maxBottom = bounds.bottom - HOVER_PREVIEW_VIEWPORT_MARGIN;
  const fitsRight = triggerRect.right + HOVER_PREVIEW_GAP + HOVER_PREVIEW_WIDTH <= maxRight;
  const fitsLeft = triggerRect.left - HOVER_PREVIEW_GAP - HOVER_PREVIEW_WIDTH >= minLeft;
  if (fitsRight || fitsLeft) {
    const canOpenDown = triggerRect.top + previewHeight <= maxBottom;
    return {
      left: fitsRight
        ? triggerRect.right + HOVER_PREVIEW_GAP
        : triggerRect.left - HOVER_PREVIEW_GAP - HOVER_PREVIEW_WIDTH,
      top: canOpenDown
        ? Math.max(minTop, triggerRect.top)
        : Math.max(minTop, triggerRect.bottom - previewHeight),
    };
  }
  const fitsBelow = triggerRect.bottom + HOVER_PREVIEW_GAP + previewHeight <= maxBottom;
  return {
    left: Math.max(minLeft, Math.min(triggerRect.right - HOVER_PREVIEW_WIDTH, maxRight - HOVER_PREVIEW_WIDTH)),
    top: fitsBelow
      ? triggerRect.bottom + HOVER_PREVIEW_GAP
      : Math.max(minTop, triggerRect.top - HOVER_PREVIEW_GAP - previewHeight),
  };
}

function formatIndexWarning(warning: string): string {
  switch (warning) {
    case "malformed_frontmatter":
      return "Malformed frontmatter, shown as Markdown";
    case "unknown_type":
      return "Unknown type, shown as article";
    case "invalid_saved_at":
      return "Invalid date, using file date";
    case "unsupported_tag_shape":
      return "Some tags ignored";
    default:
      return warning.replaceAll("_", " ");
  }
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function resolveDetailMediaReference(vaultPath: string, src: string | null): string | null {
  if (!src) return null;
  return isSafeUrl(src) ? src : mediaUrl(vaultPath, src);
}

/** No part of the earlier form: a note in the current form. */
const NO_PENDING_PARTS: readonly PendingPartRow[] = [];

/**
 * The open element's content: the note's text, in the reading mode until its
 * edit session opens, then in the editor (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ1,
 * ОЭ2). One rule for every element: its kind, the source of its record and its
 * file are not read. Media stands where its embed stands in the text, a part
 * of the earlier form where the conversion will write it (ОЭ5). Under the last
 * line the column goes on to the bottom of the view, and a press there puts
 * the caret at the end of the text (ОЭ4).
 */
function DetailElementContent({
  element,
  fullElement,
  scrollAnchor,
  vaultPath,
  thumbsRootPath,
  tags,
  currentTag,
  onCreateMediaAssetElement,
  onCreateChannelAndMediaAssetElement,
  onRenameMediaAsset,
  onRemoveMediaAssetFromElement,
  onDeleteMediaAsset,
  onDeleteSourceVideo,
  onSourceVideoDownloaded,
  onOpenImagePreview,
  onOpenRelatedNote,
  onTextSelectionDrop,
  onCreateChannelAndTextSelectionElement,
  onTextSelectionDelete,
  readingElement,
  onBodyWritten,
  onEditedBodyWritten,
  onBodyStale,
}: {
  element: LightElement | IndexedElement;
  fullElement: IndexedElement | null;
  /** The element the reading mode's derivations read (Л14). */
  readingElement: LightElement | IndexedElement;
  scrollAnchor?: string | null;
  vaultPath: string;
  thumbsRootPath?: string;
  tags: TagCount[];
  currentTag?: string;
  onCreateMediaAssetElement: (asset: MediaAssetRef, tag: string) => Promise<void>;
  onCreateChannelAndMediaAssetElement: (asset: MediaAssetRef, tag: string) => Promise<void>;
  onRenameMediaAsset: (asset: MediaAssetRef, newStem: string) => Promise<void>;
  onRemoveMediaAssetFromElement: (asset: MediaAssetRef) => Promise<void>;
  onDeleteMediaAsset: (asset: MediaAssetRef) => Promise<void>;
  onDeleteSourceVideo: (slug: string, videoId: string) => Promise<void>;
  onSourceVideoDownloaded: () => Promise<void>;
  onOpenImagePreview: (preview: ImagePreviewRequest) => void;
  onOpenRelatedNote: (slug: string, place?: OpenPlace) => void;
  onTextSelectionDrop?: (payload: MineTextSelectionDragPayload, tag: string) => void;
  onCreateChannelAndTextSelectionElement: (
    payload: MineTextSelectionDragPayload,
    tag: string,
  ) => Promise<void>;
  onTextSelectionDelete?: (payload: MineTextSelectionDragPayload) => void | Promise<void>;
  /** A task write changed the file: the element read anew (Ч12.3). */
  onBodyWritten: (element: IndexedElement) => void;
  /** The editor wrote its text: the element read anew (Л3.7). */
  onEditedBodyWritten: (element: IndexedElement) => void;
  /** A task write found the file changed: read the body again. */
  onBodyStale: () => void;
}) {
  const resolvedThumbsRoot = thumbsRootPath ?? fallbackThumbsRoot(vaultPath);
  // The open element draws its previews again under their new addresses once
  // its pictures were written again (SPEC_THUMBNAILS.md, «Адрес картинки»).
  const picturesVersion = useElementPicturesVersion(element.slug);
  // By the manifest's text: an element read anew with the same manifest keeps it.
  const rawPreviewManifest = (fullElement ?? element).preview_manifest;
  const previewManifest = useMemo(
    () => normalizeDetailPreviewManifest(rawPreviewManifest),
    [rawPreviewManifest],
  );
  // The whole text comes with the element read from its file (`fullElement`,
  // read by Detail, which reports a read that fails); until then the feed's
  // start of it. While the editor writes the text, the reading mode keeps the
  // element it read (Л14).
  const body = readingElement.body;
  const pendingParts = readingElement.pending_parts ?? NO_PENDING_PARTS;
  const recordedWidth = readingElement.width;
  const recordedHeight = readingElement.height;
  const primaryPreviewPath = previewManifest?.primaryPreviewPath ?? null;
  // Only the feed's light row knows (Х5).
  const contentInCloud = "content_in_cloud" in element && element.content_in_cloud === true;
  // What a part of the earlier form is drawn with before its own file
  // arrives: the record's size of the file and the element's preview of it
  // (МТ2.4; SPEC_CLOUD_STORAGE.md, Х8).
  const pendingPartFacts = useMemo<PendingPartFacts>(() => ({
    recordedSize: detailMediaSize(recordedWidth, recordedHeight),
    backingPreview: primaryPreviewPath
      ? previewAssetUrl(resolvedThumbsRoot, primaryPreviewPath)
      : thumbnailUrl(resolvedThumbsRoot, element.slug),
    contentInCloud,
    // The addresses carry the version of the element's pictures, which
    // `picturesVersion` names.
  }), [element.slug, primaryPreviewPath, recordedHeight, recordedWidth, resolvedThumbsRoot, picturesVersion, contentInCloud]);
  const videoTitle = getDisplayTitle(element) ?? getNavigationLabel(element);
  const elementSlug = element.slug;
  const elementUrl = element.url;
  const elementThumbnail = element.thumbnail;
  const elementVideoCovers = element.video_covers;
  // What a player of the text needs of its element: the rows its cover is
  // read from (МТ11.5) and the actions of a video of the element (МТ11.7).
  const sourceVideos = useMemo<ArticleSourceVideos>(
    () => ({
      slug: elementSlug,
      element: { url: elementUrl, thumbnail: elementThumbnail, video_covers: elementVideoCovers },
      title: videoTitle,
      onDelete: (videoId) => onDeleteSourceVideo(elementSlug, videoId),
      onDownloaded: onSourceVideoDownloaded,
    }),
    [elementSlug, elementThumbnail, elementUrl, elementVideoCovers, onDeleteSourceVideo, onSourceVideoDownloaded, videoTitle],
  );
  const sourceBodyHash = fullElement?.body_hash ?? (isIndexedElement(element) ? element.body_hash : null);
  return (
    <>
      <ArticleBody
        body={body}
        pendingParts={pendingParts}
        pendingPartFacts={pendingPartFacts}
        vaultPath={vaultPath}
        thumbsRootPath={resolvedThumbsRoot}
        previewManifest={previewManifest}
        sourceSlug={element.slug}
        sourceBodyHash={sourceBodyHash}
        sourceVideos={sourceVideos}
        scrollAnchor={scrollAnchor}
        tags={tags}
        currentTag={currentTag}
        onCreateMediaAssetElement={onCreateMediaAssetElement}
        onCreateChannelAndMediaAssetElement={onCreateChannelAndMediaAssetElement}
        onRenameMediaAsset={onRenameMediaAsset}
        onRemoveMediaAssetFromElement={onRemoveMediaAssetFromElement}
        onDeleteMediaAsset={onDeleteMediaAsset}
        onOpenImagePreview={onOpenImagePreview}
        onOpenRelatedNote={onOpenRelatedNote}
        onTextSelectionDrop={onTextSelectionDrop}
        onCreateChannelAndTextSelectionElement={onCreateChannelAndTextSelectionElement}
        onTextSelectionDelete={onTextSelectionDelete}
        onBodyWritten={onBodyWritten}
        onEditedBodyWritten={onEditedBodyWritten}
        onBodyStale={onBodyStale}
      />
      <TextEndArea />
    </>
  );
}

/**
 * The column under the text's last line, to the bottom of the view: a press
 * there puts the caret at the end of the text, as in Obsidian's editor
 * (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ4). The focus stays where it is while the
 * text is in the reading mode: there is no caret to put.
 */
function TextEndArea() {
  return (
    <div
      aria-hidden="true"
      className="min-h-0 flex-1"
      data-detail-text-end
      onMouseDown={(event) => {
        if (event.button !== 0) return;
        const column = event.currentTarget.parentElement;
        const editor = column ? noteTextEndWithin(column) : null;
        if (!editor) return;
        // The press would focus the element's root; the caret goes into the text.
        event.preventDefault();
        editor.focusAtEnd({ scroll: false });
      }}
    />
  );
}

/** What a press can land on inside the frame of a medium besides the medium:
 *  a control of its own (the cloud state's «Try again», a link, a field, a
 *  menu row). */
const MEDIA_FRAME_CONTROL = "button, a[href], input, textarea, select, [role='button'], [role='menuitem']";

/** Whether a press inside the frame of a medium (`MediaAssetActionFrame`)
 *  lands on one of its controls rather than on the medium. A click, a key on
 *  a focused button or a press on such a control does what the control does
 *  and nothing of the frame: it neither opens the picture's full-screen view
 *  nor starts a drag. Until 17.11.2026 «Try again» of a picture in iCloud also
 *  opened the view, and the next Escape closed the view, not the element. */
function pressesControlInFrame(event: { target: EventTarget; currentTarget: EventTarget }): boolean {
  if (!(event.target instanceof Element) || !(event.currentTarget instanceof Element)) return false;
  const control = event.target.closest(MEDIA_FRAME_CONTROL);
  return control !== null && control !== event.currentTarget && event.currentTarget.contains(control);
}

function MediaAssetActionFrame({
  asset,
  vaultPath,
  thumbsRootPath,
  tags,
  currentTag,
  canDrag,
  imageSrc,
  fullSizeImageSrc,
  onOpenImagePreview = noopOpenImagePreview,
  onCreateMediaAssetElement,
  onCreateChannelAndMediaAssetElement,
  onRenameMediaAsset,
  onRemoveMediaAssetFromElement,
  onDeleteMediaAsset,
  onOpenRelatedNote,
  className,
  children,
}: {
  asset: MediaAssetRef | null;
  vaultPath: string;
  /** The space's thumbnails: the delete window draws the elements that use the
   *  file from there. */
  thumbsRootPath: string;
  tags: TagCount[];
  currentTag?: string;
  canDrag: boolean;
  imageSrc?: string;
  fullSizeImageSrc?: string;
  onOpenImagePreview?: (preview: ImagePreviewRequest) => void;
  onCreateMediaAssetElement: (asset: MediaAssetRef, tag: string) => Promise<void>;
  onCreateChannelAndMediaAssetElement: (asset: MediaAssetRef, tag: string) => Promise<void>;
  onRenameMediaAsset: (asset: MediaAssetRef, newStem: string) => Promise<void>;
  onRemoveMediaAssetFromElement: (asset: MediaAssetRef) => Promise<void>;
  onDeleteMediaAsset: (asset: MediaAssetRef) => Promise<void>;
  onOpenRelatedNote: (slug: string, place?: OpenPlace) => void;
  className?: string;
  children: ReactNode;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [dialog, setDialog] = useState<MediaAssetDialog | null>(null);
  const pointMenuRef = useRef<SpecPointMenuHandle>(null);
  const moreMenuRef = useRef<MediaAssetMoreMenuHandle>(null);
  // The file's one menu, as data: the ellipsis and the right click open it,
  // in the menu panel or on the page (SPEC_MENU_WINDOW.md, В1, В2).
  const mediaMenu = useMediaAssetMenu({
    asset,
    vaultPath,
    tags,
    currentTag,
    onCreateMediaAssetElement,
    onCreateChannelAndMediaAssetElement,
    // The copy is done or the element made: the menu it was chosen in closes,
    // as Copy Path's does. Only one of the two is open; the other's closing
    // does nothing.
    onDone: () => {
      pointMenuRef.current?.close();
      moreMenuRef.current?.close();
    },
    onRequestDialog: setDialog,
  });
  // Copying reads the file, and reading a file iCloud is holding downloads
  // it first: a copy that outlives the shared badge delay says so on the
  // picture too, after the menu closed (SPEC_CLOUD_STORAGE.md, Х13).
  const copyWaiting = mediaMenu.copyWaiting;
  const {
    attributes: dragAttributes,
    listeners: dragListeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({
    id: asset && canDrag
      ? `media-asset:${asset.source_slug}:${asset.media_ref}`
      : `media-asset-disabled:${asset?.media_ref ?? "none"}`,
    disabled: !asset || !canDrag,
    data: asset && canDrag
      ? {
          type: "media_asset",
          asset,
          imageSrc,
        }
      : undefined,
  });
  const dragPointerListener = (dragListeners as {
    onPointerDown?: (event: ReactPointerEvent<HTMLDivElement>) => void;
  } | undefined)?.onPointerDown;
  const canOpenImagePreview = asset?.media_kind === "image" && Boolean(fullSizeImageSrc);
  const controlsVisible = menuOpen;

  if (!asset) {
    return (
      <div
        className={cn(DETAIL_MEDIA_ACTION_FRAME_CLASSES, className)}
        data-detail-media-action-frame
      >
        {children}
      </div>
    );
  }

  return (
    <>
      <div
        ref={setDragRef}
        {...(canDrag ? dragAttributes : {})}
        {...(canDrag ? dragListeners : {})}
        className={cn(
          DETAIL_MEDIA_ACTION_FRAME_CLASSES,
          "group/detail-media",
          // No resting cursor of its own: the pointer stays default until a drag
          // actually starts, and only then becomes grabbing.
          canDrag && "select-none active:cursor-grabbing",
          isDragging && "opacity-40",
          className,
        )}
        draggable={false}
        data-detail-media-action-frame
        data-detail-inline-media-drag={canDrag ? "true" : undefined}
        data-media-asset-ref={asset.media_ref}
        onPointerDown={(event) => {
          if (event.button !== 0 || pressesControlInFrame(event)) return;
          // A picture or a video: past the window's edge, with the button
          // still down, it leaves Mine as its file; inside the window the
          // press is the page's (SPEC_MEDIA_ASSET_ACTIONS.md, «Медиа наружу»).
          armMediaFileDrag(asset.media_ref).catch((error: unknown) => {
            logFailure("drag the medium out as its file", error);
          });
          if (!canDrag) return;
          dragPointerListener?.(event);
          // Suppressing the default here would also suppress the click that
          // follows, and a click is now how the image opens. The drag sensor
          // needs an 8px move to engage, so a still press stays a click.
          if (!canOpenImagePreview) event.preventDefault();
          window.getSelection()?.removeAllRanges();
        }}
        onMouseDown={(event) => {
          if (canDrag && event.button === 0 && !canOpenImagePreview && !pressesControlInFrame(event)) {
            event.preventDefault();
          }
        }}
        onClick={(event) => {
          // A completed drag never reaches here: dnd-kit swallows the click once
          // the pointer passes the activation distance.
          if (!canOpenImagePreview || !fullSizeImageSrc || isDragging) return;
          if (pressesControlInFrame(event)) return;
          const origin = event.currentTarget;
          // What a click on the picture means is decided with the
          // editor's (SPEC_EDITING.md, Л11.1).
          actOnReadingPart({ kind: "image" }, clickEvent(event), {
            openImagePreview: () => onOpenImagePreview(imagePreviewRequest({
              src: fullSizeImageSrc,
              mediaRef: asset.media_ref,
              siblings: collectElementImages(origin),
            }, origin, event)),
          });
        }}
        onContextMenu={(event) => {
          // The menu opens here, at the pointer, asked for in this
          // handler; an enclosing surface must not open its own menu
          // over it, and the page's own never opens.
          event.preventDefault();
          event.stopPropagation();
          pointMenuRef.current?.open({ x: event.clientX, y: event.clientY });
        }}
        onDragStart={(event) => {
          if (canDrag) {
            event.preventDefault();
          }
        }}
      >
        {children}
        {copyWaiting && (
          <div
            className="absolute inset-x-0 bottom-0 z-10 flex items-center gap-2 bg-card/90 px-3 py-2"
            data-detail-copy-waiting=""
          >
            <CloudDownload className="size-[13px] text-muted-foreground" aria-hidden="true" />
            <span className="text-sm text-muted-foreground">{CLOUD_DOWNLOADING_LABEL}</span>
          </div>
        )}
        {/* A video has its own controls under the pointer, and the
            ellipsis covered them; its menu opens only on right click. */}
        {asset.media_kind !== "video" && (
          <div
            className={mediaControlsClasses(controlsVisible)}
            data-detail-media-action-menu
            onClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.stopPropagation()}
          >
            {canOpenImagePreview && fullSizeImageSrc && (
              <ExpandImageButton
                onExpand={(origin, event) => {
                  onOpenImagePreview(imagePreviewRequest({
                    src: fullSizeImageSrc,
                    mediaRef: asset.media_ref,
                    siblings: collectElementImages(origin),
                  }, origin, event));
                }}
              />
            )}
            <MediaAssetMoreMenu handleRef={moreMenuRef} menu={mediaMenu} onOpenChange={setMenuOpen} />
          </div>
        )}
      </div>
      <SpecPointMenu
        handleRef={pointMenuRef}
        spec={mediaMenu.spec}
        largest={mediaMenu.largest}
        act={mediaMenu.act}
        onOpenChange={mediaMenu.setOpen}
        surface={MEDIA_CONTEXT_MENU_SURFACE}
      />
      <RenameMediaAssetDialog
        asset={asset}
        open={dialog === "rename"}
        onOpenChange={(open) => setDialog(open ? "rename" : null)}
        onRename={onRenameMediaAsset}
      />
      <RemoveMediaAssetFromElementDialog
        asset={asset}
        open={dialog === "remove"}
        onOpenChange={(open) => setDialog(open ? "remove" : null)}
        onRemove={onRemoveMediaAssetFromElement}
      />
      <DeleteMediaAssetDialog
        asset={asset}
        vaultPath={vaultPath}
        thumbsRootPath={thumbsRootPath}
        open={dialog === "delete"}
        onOpenChange={(open) => setDialog(open ? "delete" : null)}
        onDelete={onDeleteMediaAsset}
        onOpenRelatedNote={(slug) => {
          setDialog(null);
          setMenuOpen(false);
          onOpenRelatedNote(slug);
        }}
      />
    </>
  );
}

/** The box round a picture or a video of the open element that its controls
 *  stand in: no wider than its column, no taller than the height limit (Р7),
 *  shrunk to the medium's frame, so the controls sit at the picture's corner. */
const DETAIL_MEDIA_ACTION_FRAME_CLASSES =
  "not-prose relative inline-flex max-h-[var(--detail-media-max-height)] max-w-full overflow-hidden align-top leading-none [&_img]:m-0 [&_img]:block [&_video]:m-0 [&_video]:block";

/** ⤢: opens the picture in the viewer over the window. */
function ExpandImageButton({
  onExpand,
}: {
  onExpand: (origin: HTMLElement, event: { detail: number }) => void;
}) {
  return (
    <Button
      type="button"
      variant="default"
      size="icon"
      aria-label="Expand image"
      data-detail-media-expand-button
      onClick={(event) => onExpand(event.currentTarget, event)}
    >
      <Expand className="size-[13px]" />
    </Button>
  );
}

type MediaAssetDialog = "rename" | "remove" | "delete";

/** What marks a media file's right click menu on the page. */
const MEDIA_CONTEXT_MENU_SURFACE = { "data-detail-media-context-menu": "" } as const;

interface MediaAssetMenuInput {
  /** The file, or null where the frame holds none: the menu then does
   *  nothing, and nothing opens it. */
  asset: MediaAssetRef | null;
  vaultPath: string;
  tags: TagCount[];
  currentTag?: string;
  onCreateMediaAssetElement: (asset: MediaAssetRef, tag: string) => Promise<void>;
  onCreateChannelAndMediaAssetElement: (asset: MediaAssetRef, tag: string) => Promise<void>;
  /** The copy or the new element chosen in the menu as it is open now
   *  succeeded: close it. */
  onDone: () => void;
  onRequestDialog: (dialog: MediaAssetDialog) => void;
}

interface MediaAssetMenu {
  /** The menu as it stands now. */
  spec: MenuSpec;
  /** The menu at its largest while open: with the note of a failed copy. */
  largest: MenuSpec;
  /** Carry out a choice made in the menu. */
  act: (action: MenuAction) => Promise<MenuAnswer>;
  /** The menu opened or closed: the note of a copy ends with the opening
   *  it was chosen in, so one that opens says nothing of the last copy. */
  setOpen: (open: boolean) => void;
  /** A copy of the file has outlived the badge delay: it waits for iCloud. */
  copyWaiting: boolean;
}

/**
 * A media file's menu (SPEC_MEDIA_ASSET_ACTIONS.md): its description as it
 * stands now (src/lib/openElementMenus.ts) and the way its choices are carried
 * out. The description is drawn by `MenuSpecView`, on the page and in the
 * menu panel alike (SPEC_MENU_WINDOW.md, МО16, МО23). The windows a command
 * opens are the frame's: the menu only asks for them.
 *
 * Copy Media blinks, as every chosen row does, and the copy starts once the
 * blink is over; the menu stays open meanwhile. A copy that succeeds closes
 * the menu it was chosen in. One that outlives the badge delay says under
 * the row that it waits for iCloud, and one that fails says why; the menu
 * stays with the note. A copy of the file runs once at a time: Copy Media
 * chosen again while it runs starts no second one, it waits for the first.
 *
 * A collection chosen in Create Element's picker blinks too, and the picker
 * says "Creating..." in its row, the menu open, while the element is made. An
 * element made closes the menu it was chosen in, its submenu with it; one that
 * could not be made leaves the menu with why under the picker's list
 * (SPEC_MEDIA_ASSET_ACTIONS.md, «Create Element from primary media»).
 */
function useMediaAssetMenu(input: MediaAssetMenuInput): MediaAssetMenu {
  const { tags, currentTag } = input;
  // What a choice acts on when it comes: the props as they stand.
  const now = useRef(input);
  now.current = input;
  // Copy Media copies this one file, the same way the element menu copies
  // every media file of an element (useMediaFilesCopy).
  const mediaCopy = useMediaFilesCopy(() => now.current.onDone());
  const { note: copyNote, waiting: copyWaiting, copy: copyFiles, turn } = mediaCopy;
  const spec = useMemo(
    () => mediaAssetSpec({ tags, currentTag: currentTag ?? null, copyNote }),
    [tags, currentTag, copyNote],
  );
  const largest = useMemo(
    () => (copyNote !== null ? spec : mediaAssetSpec({ tags, currentTag: currentTag ?? null, copyNote: COPY_LARGEST_NOTE })),
    [copyNote, spec, tags, currentTag],
  );
  // Each opening and each closing of the menu, counted: a new element
  // closes only the opening it was chosen in.
  const openingRef = useRef(0);
  const copyMedia = useCallback((mediaRef: string) => copyFiles([mediaRef]), [copyFiles]);

  const act = useCallback(async (action: MenuAction): Promise<MenuAnswer> => {
    const current = now.current;
    const { asset } = current;
    if (asset === null) return { kind: "done" };
    if (action.kind === "run") {
      const mediaPath = mediaAbsolutePath(current.vaultPath, asset.media_ref);
      switch (mediaMenuItemId(action.id)) {
        case "reveal":
          revealInFinder(mediaPath);
          break;
        case "copy-path":
          copyTextToClipboard(mediaPath, COPY_PATH_FAILED_TITLE);
          break;
        case "copy-media":
          // The menu stays open until the copy is done.
          copyMedia(asset.media_ref);
          break;
        case "rename":
          current.onRequestDialog("rename");
          break;
        case "remove":
          current.onRequestDialog("remove");
          break;
        case "delete":
          current.onRequestDialog("delete");
          break;
        case null:
          break;
      }
      return { kind: "done" };
    }
    // Create Element's picker: a new element of the file, in the collection
    // chosen or in none. The element made closes the menu it was chosen in,
    // unless that one closed meanwhile: a menu opened since stays.
    if (action.kind !== "widget" || action.action.kind !== "create_element") return { kind: "done" };
    const { collection, new_collection: create } = action.action;
    const opening = openingRef.current;
    try {
      if (create && collection !== null) await current.onCreateChannelAndMediaAssetElement(asset, collection);
      else await current.onCreateMediaAssetElement(asset, collection ?? "");
    } catch (error) {
      return { kind: "failed", message: textSelectionErrorMessage(error) };
    }
    if (opening === openingRef.current) now.current.onDone();
    return { kind: "done" };
  }, [copyMedia]);

  const setOpen = useCallback(() => {
    // An opening ends as the menu closes: its note and its copy's word go
    // with it (useMediaFilesCopy).
    openingRef.current += 1;
    turn();
  }, [turn]);

  return useMemo(() => ({ spec, largest, act, setOpen, copyWaiting }), [spec, largest, act, setOpen, copyWaiting]);
}

interface MediaAssetMoreMenuHandle {
  /** Its owner takes the menu away. */
  close: () => void;
}

/** The ellipsis on a picture and the file's menu off it: in the menu panel
 *  when the menu mode is `window`, else on the page (SPEC_MENU_WINDOW.md, В1). */
function MediaAssetMoreMenu({
  handleRef,
  menu,
  onOpenChange,
  className,
}: {
  handleRef: Ref<MediaAssetMoreMenuHandle>;
  menu: MediaAssetMenu;
  onOpenChange: (open: boolean) => void;
  className?: string;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const { setOpen } = menu;
  const more = useSpecMenu({
    spec: menu.spec,
    largest: menu.largest,
    act: menu.act,
    onOpenChange: (open) => {
      setOpen(open);
      onOpenChange(open);
    },
  });
  useImperativeHandle(handleRef, () => ({ close: more.hide }), [more.hide]);

  return (
    <DropdownMenu
      open={more.onPage}
      onOpenChange={(next) => {
        const button = buttonRef.current;
        if (!next || button === null) {
          more.hide();
          return;
        }
        // Asked for now, in the input's handler (МО19).
        more.show({
          rect: menuPlateOf(button).getBoundingClientRect(),
          opener: { kind: "plate" },
          byKey: lastInputIsKey(),
          contextMenu: false,
        });
      }}
      modal={false}
    >
      <DropdownMenuTrigger asChild>
        <Button
          ref={buttonRef}
          variant="default"
          size="icon"
          className={className}
          aria-label="Media actions"
          data-detail-media-more-button
          // The menu is open in the panel: the button looks as it does with
          // its menu open on the page.
          {...(more.inPanel ? { "data-state": "open", "aria-expanded": true } : {})}
        >
          <MoreHorizontal className="size-[13px]" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <MenuSpecView spec={menu.spec} dispatch={menu.act} open={more.onPage} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function RenameMediaAssetDialog({
  asset,
  open,
  onOpenChange,
  onRename,
}: {
  asset: MediaAssetRef;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRename: (asset: MediaAssetRef, newStem: string) => Promise<void>;
}) {
  const [value, setValue] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const extension = mediaExtension(asset.media_ref);

  useEffect(() => {
    if (!open) {
      setSubmitting(false);
      setError(null);
      return;
    }
    setValue(mediaStem(asset.media_ref));
    setError(null);
  }, [asset.media_ref, open]);

  const submit = async () => {
    const next = value.trim();
    if (!next) return;
    try {
      setSubmitting(true);
      setError(null);
      await onRename(asset, next);
      onOpenChange(false);
    } catch (rawError) {
      setError(mediaAssetErrorMessage(rawError));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rename media</DialogTitle>
          <DialogDescription>
            Rename only the media file. Elements and notes keep their filenames.
          </DialogDescription>
        </DialogHeader>
        {/* As Rename file: the field opens on the current name and the
            extension, which stays, stands after it. */}
        <div className="grid gap-2">
          <div className="flex items-center gap-2">
            <Input
              aria-label="Filename"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              autoFocus
              spellCheck={false}
              disabled={submitting}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void submit();
                }
              }}
            />
            {extension && (
              <span className="shrink-0 text-base text-muted-foreground">.{extension}</span>
            )}
          </div>
          {error && <p className={MODAL_ERROR_CLASS}>{error}</p>}
        </div>
        <DialogFooter>
          <DialogCancel disabled={submitting}>Cancel</DialogCancel>
          <Button onClick={() => void submit()} disabled={!value.trim() || submitting}>
            {submitting ? "Renaming…" : "Rename"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RemoveMediaAssetFromElementDialog({
  asset,
  open,
  onOpenChange,
  onRemove,
}: {
  asset: MediaAssetRef;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRemove: (asset: MediaAssetRef) => Promise<void>;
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
      <AlertDialogContent className="min-w-0 overflow-hidden">
        <AlertDialogHeader className="min-w-0">
          <AlertDialogTitle>Remove media from element?</AlertDialogTitle>
          <AlertDialogDescription>
            This removes only this media reference from the current element. The media file stays in the space.
          </AlertDialogDescription>
          <div className={MODAL_DETAIL_CLASS}>{asset.media_ref}</div>
        </AlertDialogHeader>
        {error && <p className={MODAL_ERROR_CLASS}>{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={submitting}>Cancel</AlertDialogCancel>
          {/* Breaks a link and keeps the file: the detach colour, as the
              menu item that opened this (DESIGN_SYSTEM.md, «Два уровня
              опасных действий»). */}
          <AlertDialogAction
            className="text-detach"
            disabled={submitting}
            onClick={(event) => {
              event.preventDefault();
              void (async () => {
                try {
                  setSubmitting(true);
                  setError(null);
                  await onRemove(asset);
                  onOpenChange(false);
                } catch (rawError) {
                  setError(mediaAssetErrorMessage(rawError));
                } finally {
                  setSubmitting(false);
                }
              })();
            }}
          >
            {submitting ? "Removing…" : "Remove from Element"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The description of `Delete media file?` (DESIGN_SYSTEM.md, «Тексты окон»):
 *  the file goes to the Trash, and the references cleared from the elements
 *  stay cleared even when the file comes back. An element that shows the file
 *  as its main media (`primary_media`, whichever way its note names the file:
 *  SPEC_NOTE_BODY_CONTENT.md, МТ2.5) shows nothing in its place. Until the
 *  plan names the elements, only what is true of every file is said. */
export function deleteMediaFileDescription(
  references: DeleteMediaAssetPlan["referenced_by"] | null,
): string {
  const trash = "The file goes to the Trash.";
  if (references === null || references.length === 0) return trash;
  const cleared = `${trash} Its references are removed from the elements below and do not come back if you restore the file.`;
  const showsAsMain = references.some((reference) =>
    reference.reference_kinds.includes("primary_media"),
  );
  return showsAsMain
    ? `${cleared} Elements that show it as their main media will show nothing in its place.`
    : cleared;
}

export function DeleteMediaAssetDialog({
  asset,
  vaultPath,
  thumbsRootPath,
  open,
  onOpenChange,
  onDelete,
  onOpenRelatedNote,
}: {
  asset: MediaAssetRef;
  vaultPath: string | null;
  /** The space's thumbnails, where the elements that use the file are drawn
   *  from. Until 09.11.2026 the window looked in the old folder inside the
   *  space, which a space with its own derived store leaves empty. */
  thumbsRootPath: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDelete: (asset: MediaAssetRef) => Promise<void>;
  onOpenRelatedNote: (slug: string, place?: OpenPlace) => void;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<DeleteMediaAssetPlan | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const previewSrc = vaultPath ? mediaUrl(vaultPath, asset.media_ref) : "";
  const references = plan?.referenced_by ?? [];

  useEffect(() => {
    if (!open) {
      setSubmitting(false);
      setError(null);
      setPlan(null);
      setPlanLoading(false);
      setPlanError(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    setPlan(null);
    setPlanError(null);
    setPlanLoading(true);
    void prepareDeleteMediaAsset(asset.media_ref)
      .then((nextPlan) => {
        if (!cancelled) {
          setPlan(nextPlan);
        }
      })
      .catch((rawError) => {
        if (!cancelled) {
          setPlanError(mediaAssetErrorMessage(rawError));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setPlanLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [asset.media_ref, open]);

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent widthRole="content" className="min-w-0 overflow-hidden" data-delete-media-dialog="">
        <AlertDialogHeader className="min-w-0">
          <AlertDialogTitle>Delete media file?</AlertDialogTitle>
          <AlertDialogDescription>
            {deleteMediaFileDescription(plan?.referenced_by ?? null)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex min-w-0">
          <div className="flex h-24 w-32 items-center justify-center overflow-hidden rounded-1 border border-border bg-component-fill">
            {asset.media_kind === "image" ? (
              // A file that will not load keeps the tile's fill (Е6.8).
              <MissingAwareImage
                src={previewSrc}
                className="h-full w-full object-cover"
              />
            ) : asset.media_kind === "video" ? (
              <video
                src={previewSrc}
                className="h-full w-full object-cover"
                muted
                preload="metadata"
              />
            ) : (
              <span className="px-3 text-center text-sm text-muted-foreground">
                Media file
              </span>
            )}
          </div>
        </div>
        {/* A label over what it names, 8px apart, as a title over its
            description. */}
        <div className="grid min-w-0 gap-2">
          <div className={METADATA_LABEL_CLASSES}>Connected elements</div>
          <div
            className="min-w-0 overflow-y-auto pr-1"
            style={{ maxHeight: DELETE_MEDIA_CONNECTED_ELEMENTS_MAX_HEIGHT_PX }}
            data-delete-media-connected-elements-scroll
            data-visible-element-count={DELETE_MEDIA_CONNECTED_ELEMENTS_VISIBLE_COUNT}
          >
            {planLoading ? (
              <div className="text-sm text-muted-foreground">
                Checking elements…
              </div>
            ) : planError ? null : references.length > 0 ? (
              <MediaAssetReferenceElements
                references={references}
                vaultPath={vaultPath}
                thumbsRootPath={thumbsRootPath}
                onOpenRelatedNote={onOpenRelatedNote}
              />
            ) : (
              <div className="text-sm text-muted-foreground">
                No elements use this file.
              </div>
            )}
          </div>
        </div>
        {planError && <p className={MODAL_ERROR_CLASS}>{planError}</p>}
        {error && <p className={MODAL_ERROR_CLASS}>{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={submitting}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={submitting || planLoading || Boolean(planError)}
            onClick={(event) => {
              event.preventDefault();
              void (async () => {
                try {
                  setSubmitting(true);
                  setError(null);
                  if (!plan) return;
                  await onDelete({ ...asset, media_ref: plan.media_ref });
                  onOpenChange(false);
                } catch (rawError) {
                  setError(mediaAssetErrorMessage(rawError));
                } finally {
                  setSubmitting(false);
                }
              })();
            }}
          >
            {submitting ? "Deleting…" : "Delete media"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function MediaAssetReferenceElements({
  references,
  vaultPath,
  thumbsRootPath,
  onOpenRelatedNote,
}: {
  references: DeleteMediaAssetPlan["referenced_by"];
  vaultPath: string | null;
  thumbsRootPath: string;
  onOpenRelatedNote: (slug: string, place?: OpenPlace) => void;
}) {
  const relatedNoteRowRefs = useRef(new Map<string, HTMLElement>());
  const hoverPreviewRef = useRef<HTMLDivElement | null>(null);
  const referencePointer = useHoverIntent();
  const referencePreviewOpener = useHoverPreviewOpener(referencePointer.isSlow);
  const relatedNotes = useMemo(() => references.map((reference) => reference.slug), [references]);
  const relatedNotesKey = relatedNotes.join("\u0000");
  const fallbackLabels = useMemo(
    () =>
      new Map(
        references.map((reference) => [
          reference.slug,
          mediaAssetReferenceTitle(reference),
        ]),
      ),
    [references],
  );
  const [relatedNoteElements, setRelatedNoteElements] = useState<Map<string, IndexedElement | null> | null>(null);
  const motionGate = useDetailMotionGate();
  const [hoveredRelatedNote, setHoveredRelatedNote] = useState<HoveredRelatedNote | null>(null);
  const [hoverPreviewPosition, setHoverPreviewPosition] = useState<HoverPreviewPosition | null>(null);

  useEffect(() => {
    if (relatedNotes.length === 0) {
      setRelatedNoteElements(null);
      return;
    }
    let cancelled = false;
    setRelatedNoteElements(null);
    void Promise.all(
      relatedNotes.map(async (slug) => {
        const baseSlug = baseRelatedNoteSlug(slug);
        return { slug: baseSlug, element: await getElement(baseSlug) };
      }),
    ).then((results) => {
      motionGate.defer(() => {
        if (cancelled) return;
        setRelatedNoteElements(
          new Map(results.map(({ slug, element }) => [slug, element])),
        );
      });
    });
    return () => {
      cancelled = true;
    };
  }, [motionGate, relatedNotes, relatedNotesKey]);

  const openRelatedNotePreview = useCallback((note: HoveredRelatedNote) => {
    setHoveredRelatedNote(null);
    referencePreviewOpener.request(() => setHoveredRelatedNote(note));
  }, [referencePreviewOpener]);

  const requestCloseRelatedNotePreview = useCallback(() => {
    referencePreviewOpener.hide();
    setHoveredRelatedNote(null);
  }, [referencePreviewOpener]);

  const hoveredRelatedNoteElement = hoveredRelatedNote
    ? relatedNoteElements?.get(hoveredRelatedNote.slug) ?? null
    : null;

  useEffect(() => {
    if (!hoveredRelatedNote) {
      setHoverPreviewPosition(null);
      return;
    }
    const button = relatedNoteRowRefs.current.get(hoveredRelatedNote.rowKey);
    if (!button) {
      setHoverPreviewPosition(null);
      return;
    }

    const triggerRect = button.getBoundingClientRect();
    const previewHeight =
      hoverPreviewRef.current?.getBoundingClientRect().height ??
      HOVER_PREVIEW_FALLBACK_HEIGHT;
    setHoverPreviewPosition(computeHoverPreviewPosition(triggerRect, previewHeight, hoverPreviewBounds(button)));
  }, [hoveredRelatedNote, hoveredRelatedNoteElement]);

  useEffect(() => {
    if (!hoveredRelatedNote || !hoverPreviewPosition || !hoverPreviewRef.current) {
      return;
    }
    const button = relatedNoteRowRefs.current.get(hoveredRelatedNote.rowKey);
    if (!button) return;

    const triggerRect = button.getBoundingClientRect();
    const previewHeight = hoverPreviewRef.current.getBoundingClientRect().height;
    const nextPosition = computeHoverPreviewPosition(triggerRect, previewHeight, hoverPreviewBounds(button));
    if (
      Math.abs(nextPosition.top - hoverPreviewPosition.top) > 1 ||
      Math.abs(nextPosition.left - hoverPreviewPosition.left) > 1
    ) {
      setHoverPreviewPosition(nextPosition);
    }
  }, [hoveredRelatedNote, hoverPreviewPosition, hoveredRelatedNoteElement]);

  const hoverPreview =
    vaultPath && hoverPreviewPosition && hoveredRelatedNoteElement ? (
      <div
        ref={hoverPreviewRef}
        className="pointer-events-none fixed z-50"
        style={{
          top: hoverPreviewPosition.top,
          left: hoverPreviewPosition.left,
          width: HOVER_PREVIEW_WIDTH,
        }}
        data-related-note-hover-preview
      >
        <ReadOnlyElementPreview
          element={hoveredRelatedNoteElement}
          vaultPath={vaultPath}
          thumbsRootPath={thumbsRootPath}
          width={HOVER_PREVIEW_WIDTH}
        />
      </div>
    ) : null;

  return (
    <>
      {hoverPreview && typeof document !== "undefined"
        ? createPortal(hoverPreview, document.body)
        : null}
      <ElementReferenceList
        references={relatedNotes}
        referenceElements={relatedNoteElements}
        fallbackLabels={fallbackLabels}
        resolvedThumbsRoot={thumbsRootPath}
        onOpenReference={onOpenRelatedNote}
        referenceRowRefs={relatedNoteRowRefs}
        onReferencePreviewEnter={openRelatedNotePreview}
        onReferencePreviewLeave={requestCloseRelatedNotePreview}
        referencePointer={referencePointer}
      />
    </>
  );
}

// ─── Markdown renderer for article body ─────────────────────────────────────

/** The editor, its own part of the bundle, loaded when it is first shown
 *  (SPEC_EDITING.md, Л0.6), or before that when the element's window asks for
 *  it (`preloadNoteEditor`). */
let loadedNoteEditor: typeof import("./editing/NoteEditor").NoteEditor | null = null;
let noteEditorModule: Promise<typeof import("./editing/NoteEditor")> | null = null;
function loadNoteEditor() {
  noteEditorModule ??= import("./editing/NoteEditor").then((module) => {
    loadedNoteEditor = module.NoteEditor;
    return module;
  });
  return noteEditorModule;
}
const LazyNoteEditor = lazy(async () => ({ default: (await loadNoteEditor()).NoteEditor }));

/** Loads the editor's part of the bundle ahead of its first showing: the
 *  element's window opens an element in it without waiting on the module in the
 *  middle of its motion (SPEC_ELEMENT_PEEK.md, О12). */
export function preloadNoteEditor(): Promise<unknown> {
  return loadNoteEditor();
}

/** Reads a text once ahead of the first element (SPEC_READING_MODE.md, Ч0.6):
 *  the engine compiles the reading's functions when they first run, and every
 *  element opens through them (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ8). */
export function warmReading(): void {
  warmArticleReading();
}

/** The editor, at once when its module is loaded (a lazy component waits a
 *  render for a module it has not met, even a loaded one). */
function NoteEditor(props: ComponentProps<typeof LazyNoteEditor>) {
  const Loaded = loadedNoteEditor;
  return Loaded ? <Loaded {...props} /> : <LazyNoteEditor {...props} />;
}

function ArticleBody({
  pendingParts,
  pendingPartFacts,
  body,
  vaultPath,
  thumbsRootPath,
  previewManifest,
  sourceSlug,
  sourceBodyHash,
  sourceVideos = null,
  scrollAnchor,
  tags,
  currentTag,
  onCreateMediaAssetElement,
  onCreateChannelAndMediaAssetElement,
  onRenameMediaAsset,
  onRemoveMediaAssetFromElement,
  onDeleteMediaAsset,
  onOpenImagePreview,
  onOpenRelatedNote,
  onTextSelectionDrop,
  onCreateChannelAndTextSelectionElement,
  onTextSelectionDelete,
  onBodyWritten,
  onEditedBodyWritten,
  onBodyStale,
}: {
  /** What the players of the text's YouTube lines need of the element. */
  sourceVideos?: ArticleSourceVideos | null;
  /** The parts of the earlier form the text does not show yet: drawn where
   *  the conversion will write them (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ5). */
  pendingParts: readonly PendingPartRow[];
  /** What a part of the earlier form is drawn with before its file arrives. */
  pendingPartFacts: PendingPartFacts;
  body: string;
  vaultPath: string;
  thumbsRootPath: string;
  previewManifest: ReturnType<typeof normalizeDetailPreviewManifest>;
  sourceSlug?: string;
  sourceBodyHash?: string | null;
  /** The part after `#` of the link the element was opened by (`Heading`,
   *  `A#B`, `^id`): the article scrolls to that place (Ч11.8). */
  scrollAnchor?: string | null;
  tags: TagCount[];
  currentTag?: string;
  onCreateMediaAssetElement: (asset: MediaAssetRef, tag: string) => Promise<void>;
  onCreateChannelAndMediaAssetElement: (asset: MediaAssetRef, tag: string) => Promise<void>;
  onRenameMediaAsset: (asset: MediaAssetRef, newStem: string) => Promise<void>;
  onRemoveMediaAssetFromElement: (asset: MediaAssetRef) => Promise<void>;
  onDeleteMediaAsset: (asset: MediaAssetRef) => Promise<void>;
  onOpenImagePreview: (preview: ImagePreviewRequest) => void;
  onOpenRelatedNote: (slug: string, place?: OpenPlace) => void;
  onTextSelectionDrop?: (payload: MineTextSelectionDragPayload, tag: string) => void;
  onCreateChannelAndTextSelectionElement: (
    payload: MineTextSelectionDragPayload,
    tag: string,
  ) => Promise<void>;
  onTextSelectionDelete?: (payload: MineTextSelectionDragPayload) => void | Promise<void>;
  /** A task write changed the file: the element read anew (Ч12.3). */
  onBodyWritten: (element: IndexedElement) => void;
  /** The editor wrote its text: the element read anew (Л3.7); the body the
   *  article reads stays (Л14). */
  onEditedBodyWritten: (element: IndexedElement) => void;
  /** A task write found the file changed: the element reads its body again. */
  onBodyStale: () => void;
}) {
  const articleRef = useRef<HTMLDivElement | null>(null);
  const selectionFrameRef = useRef<number | null>(null);
  const selectionHandleLockedRef = useRef(false);
  const selectionMenuOpenRef = useRef(false);
  const [selectionHandle, setSelectionHandle] = useState<TextSelectionHandleState | null>(null);
  const hasTextSelectionActions = Boolean(onTextSelectionDrop || onTextSelectionDelete);

  const buildTextSelectionDragPayload = useCallback((dragTarget: Node | null): MineTextSelectionDragPayload | null => {
    if (!sourceSlug || !sourceBodyHash || !articleRef.current) {
      return null;
    }
    const root = articleRef.current;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selectionIntersectsNode(selection, root)) {
      return null;
    }
    if (dragTarget && root.contains(dragTarget) && !selectionIntersectsNode(selection, dragTarget)) {
      return null;
    }
    const selectedText = selection.toString().trim();
    if (!selectedText) {
      return null;
    }
    const renderedRange = findFirstSelectedMarkdownBlockRange(root, selection);
    const start = renderedRange ? markdownSourceByteOffset(body, renderedRange.start) : null;
    const end = renderedRange ? markdownSourceByteOffset(body, renderedRange.end) : null;
    const range = start !== null && end !== null ? { start, end } : null;
    if (!range) {
      return null;
    }
    return {
      type: "text_selection",
      sourceSlug,
      selectedText,
      firstMarkdownBlockStart: range.start,
      firstMarkdownBlockEnd: range.end,
      sourceBodyHash,
    };
  }, [body, sourceBodyHash, sourceSlug]);

  const updateTextSelectionHandle = useCallback(() => {
    if (selectionHandleLockedRef.current || selectionMenuOpenRef.current) {
      return;
    }
    if (!hasTextSelectionActions || !articleRef.current) {
      setSelectionHandle(null);
      return;
    }
    const root = articleRef.current;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selectionIntersectsNode(selection, root)) {
      setSelectionHandle(null);
      return;
    }
    const payload = buildTextSelectionDragPayload(null);
    const rect = firstSelectionClientRect(selection)
      ?? firstSelectedMarkdownBlockNode(root, selection)?.getBoundingClientRect();
    if (!payload || !rect || rect.width === 0 && rect.height === 0) {
      setSelectionHandle(null);
      return;
    }
    setSelectionHandle({
      payload,
      anchorRect: textSelectionAnchorRect(rect),
      safeBounds: textSelectionSafeBounds(root),
    });
  }, [buildTextSelectionDragPayload, hasTextSelectionActions]);

  const scheduleTextSelectionHandleUpdate = useCallback(() => {
    if (selectionFrameRef.current != null) {
      window.cancelAnimationFrame(selectionFrameRef.current);
    }
    selectionFrameRef.current = window.requestAnimationFrame(() => {
      selectionFrameRef.current = null;
      updateTextSelectionHandle();
    });
  }, [updateTextSelectionHandle]);

  const unlockTextSelectionHandle = useCallback(() => {
    selectionHandleLockedRef.current = false;
    window.removeEventListener("pointerup", unlockTextSelectionHandle, true);
    window.removeEventListener("pointercancel", unlockTextSelectionHandle, true);
    scheduleTextSelectionHandleUpdate();
  }, [scheduleTextSelectionHandleUpdate]);

  const lockTextSelectionHandle = useCallback(() => {
    selectionHandleLockedRef.current = true;
    window.addEventListener("pointerup", unlockTextSelectionHandle, true);
    window.addEventListener("pointercancel", unlockTextSelectionHandle, true);
  }, [unlockTextSelectionHandle]);

  const handleTextSelectionDelete = useCallback(async (payload: MineTextSelectionDragPayload) => {
    await onTextSelectionDelete?.(payload);
    setSelectionHandle(null);
    window.getSelection()?.removeAllRanges();
  }, [onTextSelectionDelete]);

  const dismissTextSelectionHandle = useCallback(() => {
    selectionHandleLockedRef.current = false;
    window.removeEventListener("pointerup", unlockTextSelectionHandle, true);
    window.removeEventListener("pointercancel", unlockTextSelectionHandle, true);
    setSelectionHandle(null);
    window.getSelection()?.removeAllRanges();
  }, [unlockTextSelectionHandle]);

  useEffect(() => {
    if (!hasTextSelectionActions) {
      setSelectionHandle(null);
      return undefined;
    }
    document.addEventListener("selectionchange", scheduleTextSelectionHandleUpdate);
    window.addEventListener("resize", scheduleTextSelectionHandleUpdate);
    window.addEventListener("scroll", scheduleTextSelectionHandleUpdate, true);
    return () => {
      document.removeEventListener("selectionchange", scheduleTextSelectionHandleUpdate);
      window.removeEventListener("resize", scheduleTextSelectionHandleUpdate);
      window.removeEventListener("scroll", scheduleTextSelectionHandleUpdate, true);
      if (selectionFrameRef.current != null) {
        window.cancelAnimationFrame(selectionFrameRef.current);
        selectionFrameRef.current = null;
      }
    };
  }, [hasTextSelectionActions, scheduleTextSelectionHandleUpdate]);

  // The same parts read again (the element read anew after a write) keep
  // their node: the editor's widget is not drawn again (ОЭ5).
  const lead = usePendingPartsLead(pendingParts, pendingPartFacts);
  const noteEmbeds = useNoteEmbedLookups(sourceSlug);
  const tasks = useTaskToggles(sourceSlug, sourceBodyHash ?? null, {
    onWritten: onBodyWritten,
    onStale: onBodyStale,
  });

  // Whether the article shows the whole body: a long one is drawn in parts
  // after its start (Ч0.7).
  const [articleWhole, setArticleWhole] = useState(false);
  // The place the element opened at, once jumped to: a body written later (a
  // task box) keeps the reader where they are.
  const jumpedAnchorRef = useRef<string | null>(null);
  useEffect(() => {
    const anchor = scrollAnchor ? parseArticleAnchor(scrollAnchor) : null;
    const jump = `${sourceSlug ?? ""}\u0000${scrollAnchor ?? ""}`;
    // The place may stand in a part not drawn yet: the jump waits for the
    // whole article, and the parts drawn after the place's do not move it.
    if (!anchor || !articleRef.current || jumpedAnchorRef.current === jump || !articleWhole) return;
    const root = articleRef.current;
    // ↵ in the search opened the element at its place: the jump lands at once
    // at every level; a click on a result scrolls by the level (В5). Read
    // now: a later input changes what the page heard last.
    const byKey = lastInputIsKey();
    let frame: number | null = null;
    let current = true;
    // The embeds' first answers move what stands under them, and WebKit
    // keeps no scroll anchor: the jump waits for them (Ч11.4). The body may
    // still be the feed's start of it: the jump is tried again with the
    // whole body, and a place the note has not stays at the top (Ч11.8).
    void noteEmbeds.settled().then(() => {
      if (!current) return;
      frame = window.requestAnimationFrame(() => {
        const node = findArticleAnchor(root, body, anchor);
        if (!node) return;
        jumpedAnchorRef.current = jump;
        node.scrollIntoView?.({ block: "center", behavior: scrollBehavior({ byKey }) });
        node.setAttribute("data-scroll-anchor-hit", "true");
        window.setTimeout(() => {
          node.removeAttribute("data-scroll-anchor-hit");
        }, 1400);
      });
    });
    return () => {
      current = false;
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [articleWhole, body, noteEmbeds, scrollAnchor, sourceSlug]);

  const media = useMemo<ArticleMediaState>(
    () => ({
      body,
      vaultPath,
      thumbsRootPath,
      previewManifest,
      sourceSlug,
      tags,
      currentTag,
      sourceVideos,
      onCreateMediaAssetElement,
      onCreateChannelAndMediaAssetElement,
      onRenameMediaAsset,
      onRemoveMediaAssetFromElement,
      onDeleteMediaAsset,
      onOpenImagePreview,
      onOpenRelatedNote,
    }),
    [
      body,
      currentTag,
      sourceVideos,
      onCreateMediaAssetElement,
      onCreateChannelAndMediaAssetElement,
      onDeleteMediaAsset,
      onOpenImagePreview,
      onOpenRelatedNote,
      onRemoveMediaAssetFromElement,
      onRenameMediaAsset,
      previewManifest,
      sourceSlug,
      tags,
      thumbsRootPath,
      vaultPath,
    ],
  );

  const article = (
    <ArticleMarkdown
      rootRef={articleRef}
      onMouseUp={scheduleTextSelectionHandleUpdate}
      onKeyUp={scheduleTextSelectionHandleUpdate}
      onWholeChange={setArticleWhole}
      data-article-body
      data-content-font=""
      body={body}
      sourceSlug={sourceSlug}
      vaultPath={vaultPath}
      thumbsRootPath={thumbsRootPath}
      noteEmbeds={noteEmbeds}
      tasks={tasks}
      image={ArticleBodyImage}
      onOpenNote={onOpenRelatedNote}
      lead={lead}
    >
      {selectionHandle && (
        <TextSelectionActionBar
          state={selectionHandle}
          tags={tags}
          currentTag={currentTag}
          onCreateElement={onTextSelectionDrop}
          onCreateChannelAndElement={onCreateChannelAndTextSelectionElement}
          onDelete={onTextSelectionDelete ? handleTextSelectionDelete : undefined}
          onInteractionStart={lockTextSelectionHandle}
          onMenuOpenChange={(open) => { selectionMenuOpenRef.current = open; }}
          onDismiss={dismissTextSelectionHandle}
        />
      )}
    </ArticleMarkdown>
  );
  // Every element opens straight in the editor (SPEC_EDITING.md, Л1, the
  // user's decision of 18.10.2026 on ЛВ1) once its whole body has come (Л2.1).
  // Until the session opens, and when the backend refuses it (a collection
  // page, Л2.5; in iCloud, read-only, gone: Л2.8, said in the tab's notice),
  // the article stays: the answer decides, not a kind
  // (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ1). The editor follows its note through
  // a rename by itself (Л4.8): it is not keyed by the slug.
  const surface = noteSurface({ body_hash: sourceBodyHash }, useContext(NoteEditingSwitch));
  // The editor's selection shows the same action bar, without Delete Text:
  // deleting is an edit there (Л11.2). While the bar is pressed or its menu
  // is open, a newer selection waits.
  const [editorSelection, setEditorSelection] = useState<EditorTextSelection | null>(null);
  const waitingEditorSelectionRef = useRef<EditorTextSelection | null | undefined>(undefined);
  const handleEditorSelection = useCallback((selection: EditorTextSelection | null) => {
    if (selectionHandleLockedRef.current || selectionMenuOpenRef.current) {
      waitingEditorSelectionRef.current = selection;
      return;
    }
    setEditorSelection(selection);
  }, []);
  const releaseEditorSelection = useCallback(() => {
    selectionHandleLockedRef.current = false;
    window.removeEventListener("pointerup", releaseEditorSelection, true);
    window.removeEventListener("pointercancel", releaseEditorSelection, true);
    const waiting = waitingEditorSelectionRef.current;
    waitingEditorSelectionRef.current = undefined;
    if (waiting !== undefined && !selectionMenuOpenRef.current) setEditorSelection(waiting);
  }, []);
  const holdEditorSelection = useCallback(() => {
    selectionHandleLockedRef.current = true;
    window.addEventListener("pointerup", releaseEditorSelection, true);
    window.addEventListener("pointercancel", releaseEditorSelection, true);
  }, [releaseEditorSelection]);
  const editorSelectionState = useMemo<TextSelectionHandleState | null>(() => (
    editorSelection
      ? {
        payload: editorSelection.payload,
        anchorRect: textSelectionAnchorRect(editorSelection.rect),
        safeBounds: textSelectionSafeBounds(editorSelection.root),
      }
      : null
  ), [editorSelection]);
  return (
    <ArticleMediaContext.Provider value={media}>
      {surface.kind === "editor" && sourceSlug && sourceBodyHash ? (
        <>
          <Suspense fallback={article}>
            <NoteEditor
              slug={sourceSlug}
              body={body}
              bodyHash={sourceBodyHash}
              fileName={`${sourceSlug.split("/").pop() ?? sourceSlug}.md`}
              vaultPath={vaultPath}
              thumbsRootPath={thumbsRootPath}
              noteEmbeds={noteEmbeds}
              image={ArticleBodyImage}
              onOpenNote={onOpenRelatedNote}
              onSaved={onEditedBodyWritten}
              lead={lead}
              scrollAnchor={scrollAnchor}
              onTextSelection={hasTextSelectionActions ? handleEditorSelection : undefined}
              fallback={article}
            />
          </Suspense>
          {editorSelection && editorSelectionState && (
            <TextSelectionActionBar
              state={editorSelectionState}
              tags={tags}
              currentTag={currentTag}
              onCreateElement={onTextSelectionDrop}
              onCreateChannelAndElement={onCreateChannelAndTextSelectionElement}
              onInteractionStart={holdEditorSelection}
              onMenuOpenChange={(open) => {
                selectionMenuOpenRef.current = open;
                if (!open) releaseEditorSelection();
              }}
              onDismiss={() => {
                editorSelection.dismiss();
                setEditorSelection(null);
              }}
            />
          )}
        </>
      ) : article}
    </ArticleMediaContext.Provider>
  );
}

/** What the player of a YouTube line of the text needs of its element. */
interface ArticleSourceVideos {
  /** The element the videos belong to: a download is named by it and by
   *  its video (МТ11.7). */
  slug: string;
  /** The rows a video's cover is read from (МТ11.5). */
  element: Pick<LightElement, "url" | "thumbnail" | "video_covers">;
  /** The element's title, the player frame's name. */
  title: string;
  /** Delete Embed of the video `videoId`, and a finished Download Media of
   *  any video of the element. */
  onDelete: (videoId: string) => Promise<void>;
  onDownloaded: () => Promise<void>;
}

/** What a picture or video of the body needs of its article: the body for
 *  its place among the body's images, the element's media and their actions. */
interface ArticleMediaState {
  body: string;
  vaultPath: string;
  thumbsRootPath: string;
  previewManifest: ReturnType<typeof normalizeDetailPreviewManifest>;
  sourceSlug?: string;
  tags: TagCount[];
  currentTag?: string;
  /** The element of the text's YouTube lines; `null` draws no player. */
  sourceVideos: ArticleSourceVideos | null;
  onCreateMediaAssetElement: (asset: MediaAssetRef, tag: string) => Promise<void>;
  onCreateChannelAndMediaAssetElement: (asset: MediaAssetRef, tag: string) => Promise<void>;
  onRenameMediaAsset: (asset: MediaAssetRef, newStem: string) => Promise<void>;
  onRemoveMediaAssetFromElement: (asset: MediaAssetRef) => Promise<void>;
  onDeleteMediaAsset: (asset: MediaAssetRef) => Promise<void>;
  onOpenImagePreview: (preview: ImagePreviewRequest) => void;
  onOpenRelatedNote: (slug: string, place?: OpenPlace) => void;
}

const ArticleMediaContext = createContext<ArticleMediaState | null>(null);

/** Set around a part of the earlier form: the medium is the `file`
 *  property's, not an embed of the text (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ5).
 *  The size the record holds and the element's preview are that file's
 *  (МТ2.4, Х8), as they were the lone picture's. */
interface PendingPartFacts {
  recordedSize: DetailMediaSize | null;
  backingPreview: string | null;
  /** The preview of the element's file could not be made: the file is in
   *  iCloud (SPEC_CLOUD_STORAGE.md, Х5). */
  contentInCloud: boolean;
}

const PendingPartContext = createContext<PendingPartFacts | null>(null);

/** The address a part of the earlier form is drawn from, as an embed of the
 *  text gives it to the picture: the file's path from the space root, a `file`
 *  that is an address on the web as it is, or the video's line in its one
 *  written form (МТ11.6). */
function pendingPartSource(part: PendingPartRow): string {
  if (part.kind === "youtube_line") return `https://www.youtube.com/watch?v=${part.value}`;
  return isLocalMediaRef(part.value) ? encodeURIComponent(part.value) : part.value;
}

/** A key that names the parts and their place. */
function pendingPartsKey(parts: readonly PendingPartRow[]): string {
  return parts.map((part) => `${part.at}\u0000${part.kind}\u0000${part.value}`).join("\u0001");
}

/** The parts of the earlier form a note's text does not show yet, each a
 *  paragraph of media of its own, as the conversion will write them (ОЭ5). */
function PendingParts({ parts, facts }: { parts: readonly PendingPartRow[]; facts: PendingPartFacts }) {
  return (
    <PendingPartContext.Provider value={facts}>
      {parts.map((part) => (
        <div
          key={`${part.kind}\u0000${part.value}`}
          className={MEDIA_STACK_CLASSES}
          data-article-media-stack=""
          data-pending-part={part.kind}
        >
          <ArticleBodyImage src={pendingPartSource(part)} alt="" />
        </div>
      ))}
    </PendingPartContext.Provider>
  );
}

/** What the reading mode and the editor draw of the parts of the earlier form,
 *  and where: the same object while the same parts stand at the same place, so
 *  an element read anew does not draw them again. */
function usePendingPartsLead(parts: readonly PendingPartRow[], facts: PendingPartFacts): (ArticleLead & EditorLead) | null {
  const { recordedSize, backingPreview, contentInCloud } = facts;
  const key = `${pendingPartsKey(parts)}\u0002${recordedSize?.width ?? ""}\u0000${recordedSize?.height ?? ""}\u0002${backingPreview ?? ""}\u0002${contentInCloud}`;
  const [kept, setKept] = useState({ key, parts, facts });
  if (kept.key !== key) setKept({ key, parts, facts });
  return useMemo(() => {
    const [first] = kept.parts;
    if (first === undefined) return null;
    const node = <PendingParts parts={kept.parts} facts={kept.facts} />;
    return { offset: first.at, key: kept.key, node, content: node };
  }, [kept]);
}

/** Image formats a page draws; any other local file but a video is a plate
 *  (ОЭ6). The core's list (`IMAGE_MEDIA_EXTS`) and SVG. */
const PICTURE_EXTENSIONS: ReadonlySet<string> = new Set([
  "jpg", "jpeg", "png", "gif", "webp", "bmp", "tiff", "tif", "heic", "heif", "avif", "svg",
]);
const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set(["mp4", "webm", "m4v", "mov"]);

/** Whether `src` names a file of the space by an extension that is neither a
 *  picture's nor a video's. An address on the web, and a name without an
 *  extension, stay pictures. */
function isLocalFileOfNoPicture(src: string): boolean {
  if (!isLocalMediaRef(src)) return false;
  const name = src.slice(src.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return false;
  const extension = name.slice(dot + 1).toLowerCase();
  return !PICTURE_EXTENSIONS.has(extension) && !VIDEO_EXTENSIONS.has(extension);
}

/**
 * The plate of a file of the text that is no picture and no video
 * (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ6; the values of the open element's file
 * plate, SPEC_FRONTEND.md): its extension on a square, its name, and the
 * path its embed gives when the name alone does not say it.
 */
function DetailFilePlate({ path }: { path: string }) {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const extension = name.slice(name.lastIndexOf(".") + 1).toUpperCase();
  return (
    <div className="flex flex-col items-center gap-3" data-detail-file-plate>
      <div className="flex h-16 w-16 items-center justify-center rounded-1 bg-accent text-lg leading-6 font-semibold text-muted-foreground">
        {extension}
      </div>
      <p className="m-0 text-base leading-6 font-semibold text-foreground">{name}</p>
      {path !== name && <p className="m-0 text-sm leading-5 text-muted-foreground">{path}</p>}
    </div>
  );
}

/** A picture or a video of the body, with its media actions (Р5, Р6,
 *  SPEC_MEDIA_ASSET_ACTIONS.md). One component for every article: what
 *  changes comes from the context, so a new body does not remount it.
 *  An embed whose address is a YouTube video is that video: its player
 *  stands at the line, in the reading mode and in the editor's widget
 *  (SPEC_NOTE_BODY_CONTENT.md, МТ11.3). */
function ArticleBodyImage({ node, src, alt, ...props }: ComponentProps<"img"> & ExtraProps) {
  const media = useContext(ArticleMediaContext);
  // Drawn in the editor's widget: its place is the editor's to count.
  const editorPlacement = useContext(EditorImagePlacementContext);
  const pendingPart = useContext(PendingPartContext);
  // The preview under the picture takes its new address once the element's
  // pictures were written again (SPEC_THUMBNAILS.md, «Адрес картинки»).
  useElementPicturesVersion(media?.sourceSlug ?? "");
  if (!media) return null;
  const {
    body,
    vaultPath,
    thumbsRootPath,
    previewManifest,
    sourceSlug,
    tags,
    currentTag,
    sourceVideos,
    onCreateMediaAssetElement,
    onCreateChannelAndMediaAssetElement,
    onRenameMediaAsset,
    onRemoveMediaAssetFromElement,
    onDeleteMediaAsset,
    onOpenImagePreview,
    onOpenRelatedNote,
  } = media;
  const youtubeVideo = sourceVideos ? parseYoutubeSource(src) : null;
  if (sourceVideos && youtubeVideo) {
    // In the frame every medium of the text stands in, which the rows of a
    // paragraph of media centre and part (Р5); the player takes the
    // column's width, as it does over the text (Р1).
    return (
      <MediaAssetActionFrame
        asset={null}
        vaultPath={vaultPath}
        thumbsRootPath={thumbsRootPath}
        tags={tags}
        currentTag={currentTag}
        canDrag={false}
        onCreateMediaAssetElement={onCreateMediaAssetElement}
        onCreateChannelAndMediaAssetElement={onCreateChannelAndMediaAssetElement}
        onRenameMediaAsset={onRenameMediaAsset}
        onRemoveMediaAssetFromElement={onRemoveMediaAssetFromElement}
        onDeleteMediaAsset={onDeleteMediaAsset}
        onOpenRelatedNote={onOpenRelatedNote}
        className="w-full"
      >
        <YoutubeSourcePlayer
          key={youtubeVideo.videoId}
          placement="body"
          source={youtubeVideo}
          poster={resolveDetailMediaReference(vaultPath, youtubeCoverReference(sourceVideos.element, youtubeVideo.videoId))}
          title={sourceVideos.title}
          slug={sourceVideos.slug}
          onDelete={() => sourceVideos.onDelete(youtubeVideo.videoId)}
          onDownloaded={sourceVideos.onDownloaded}
        />
      </MediaAssetActionFrame>
    );
  }
  const decodedSrc = decodeLocalMarkdownUrl(src ?? "");
  const previewTile = findPreviewTileForSource(previewManifest, decodedSrc);
  const resolvedSrc = previewTile?.sourcePath ?? decodedSrc;
  const originalSrc = resolveImageSrc(resolvedSrc, vaultPath);
  // A file that is no picture and no video (a PDF, a sound, an archive) is
  // its plate, with no media actions (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ6).
  if (isLocalFileOfNoPicture(decodedSrc)) {
    return <DetailFilePlate path={resolvedSrc} />;
  }
  // A part of the earlier form is the `file` property's: its actions address
  // the property (ОЭ5, SPEC_MEDIA_ASSET_ACTIONS.md, М1).
  const referenceKind: MediaAssetRef["reference_kind"] = pendingPart !== null ? "frontmatter_file" : "body_embed";
  // A part's size is the record's when the preview has none yet.
  const recordedSize = previewTile ? detailMediaSize(previewTile.width, previewTile.height) : pendingPart?.recordedSize ?? null;
  // Where this image stands among the body's `![`: Remove takes away
  // this one image and no other of the same file (Г1.4). In the editor the
  // place is counted from its document when Remove asks, not from the body
  // on every write (SPEC_EDITING.md, Л11.3, Л14).
  const nodeStartOffset = node?.position?.start.offset;
  const occurrenceIndex = pendingPart === null && editorPlacement === null && typeof nodeStartOffset === "number"
    ? inlineMediaOccurrenceIndex(body, nodeStartOffset) ?? undefined
    : undefined;
  const removeFromElement = pendingPart !== null || editorPlacement === null
    ? onRemoveMediaAssetFromElement
    : (asset: MediaAssetRef) => onRemoveMediaAssetFromElement({ ...asset, occurrence_index: editorPlacement.occurrenceIndex() });
  // Video/GIF (downloaded MP4) — render as inline autoplay video with controls.
  // Autoplay must stay muted to satisfy browser/WebView media policies.
  if (/\.(?:mp4|webm|m4v|mov)(?:\?|$)/i.test(decodedSrc)) {
    const videoAsset = sourceSlug && isLocalMediaRef(resolvedSrc)
      ? mediaAssetFromMediaRef(sourceSlug, resolvedSrc, "video", referenceKind, occurrenceIndex)
      : null;
    return (
      <MediaAssetActionFrame
        asset={videoAsset}
        vaultPath={vaultPath}
        thumbsRootPath={thumbsRootPath}
        tags={tags}
        currentTag={currentTag}
        canDrag={false}
        onCreateMediaAssetElement={onCreateMediaAssetElement}
        onCreateChannelAndMediaAssetElement={onCreateChannelAndMediaAssetElement}
        onRenameMediaAsset={onRenameMediaAsset}
        onRemoveMediaAssetFromElement={removeFromElement}
        onDeleteMediaAsset={onDeleteMediaAsset}
        onOpenRelatedNote={onOpenRelatedNote}
      >
        <DetailVideo
          key={originalSrc}
          src={originalSrc}
          recordedSize={recordedSize}
          mediaSource={resolvedSrc}
          controls
          autoPlay
          muted
          loop
        />
      </MediaAssetActionFrame>
    );
  }
  const previewSrc = previewTile?.previewPath
    ? previewAssetUrl(thumbsRootPath, previewTile.previewPath)
    : pendingPart?.backingPreview ?? null;
  const asset = sourceSlug && isExtractableLocalImage(resolvedSrc)
    ? mediaAssetFromMediaRef(sourceSlug, resolvedSrc, "image", referenceKind, occurrenceIndex)
    : null;
  return (
    <MediaAssetActionFrame
      asset={asset}
      vaultPath={vaultPath}
      thumbsRootPath={thumbsRootPath}
      tags={tags}
      currentTag={currentTag}
      canDrag
      imageSrc={previewSrc ?? originalSrc}
      fullSizeImageSrc={originalSrc}
      onCreateMediaAssetElement={onCreateMediaAssetElement}
      onCreateChannelAndMediaAssetElement={onCreateChannelAndMediaAssetElement}
      onRenameMediaAsset={onRenameMediaAsset}
      onRemoveMediaAssetFromElement={removeFromElement}
      onDeleteMediaAsset={onDeleteMediaAsset}
      onOpenImagePreview={onOpenImagePreview}
      onOpenRelatedNote={onOpenRelatedNote}
    >
      <DetailImage
        key={originalSrc}
        src={originalSrc}
        sourceWidth={recordedSize?.width}
        sourceHeight={recordedSize?.height}
        previewSrc={previewSrc}
        previewSlug={sourceSlug}
        mediaSource={resolvedSrc}
        mediaRef={isLocalMediaRef(resolvedSrc) ? resolvedSrc : null}
        contentInCloud={pendingPart?.contentInCloud ?? false}
        alt={alt ?? ""}
        className="rounded-0"
        {...props}
      />
    </MediaAssetActionFrame>
  );
}

type TextSelectionHandleState = {
  payload: MineTextSelectionDragPayload;
  anchorRect: TextSelectionAnchorRect;
  safeBounds: TextSelectionSafeBounds;
};

function textSelectionAnchorRect(rect: Pick<DOMRect, "left" | "right" | "top" | "bottom" | "width" | "height">): TextSelectionAnchorRect {
  return {
    left: rect.left,
    right: rect.right,
    top: rect.top,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
}

function textSelectionSafeBounds(root: HTMLElement): TextSelectionSafeBounds {
  const margin = TEXT_SELECTION_ACTION_BAR_VIEWPORT_MARGIN_PX;
  const rootRect = root.getBoundingClientRect();
  const hasHorizontalBounds = rootRect.width > 0;
  return {
    left: hasHorizontalBounds ? Math.max(margin, rootRect.left) : margin,
    right: hasHorizontalBounds ? Math.min(window.innerWidth - margin, rootRect.right) : window.innerWidth - margin,
    top: margin,
    bottom: window.innerHeight - margin,
  };
}

function TextSelectionActionBar({
  state,
  tags,
  currentTag,
  onCreateElement,
  onCreateChannelAndElement,
  onDelete,
  onInteractionStart,
  onMenuOpenChange,
  onDismiss,
}: {
  state: TextSelectionHandleState;
  tags: TagCount[];
  currentTag?: string;
  onCreateElement?: (payload: MineTextSelectionDragPayload, tag: string) => void | Promise<void>;
  onCreateChannelAndElement: (
    payload: MineTextSelectionDragPayload,
    tag: string,
  ) => Promise<void>;
  onDelete?: (payload: MineTextSelectionDragPayload) => void | Promise<void>;
  onInteractionStart: () => void;
  onMenuOpenChange: (open: boolean) => void;
  onDismiss: () => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    isDragging,
  } = useDraggable({
    id: `text-selection:${state.payload.sourceSlug}`,
    data: state.payload,
  });
  const pointerListener = (listeners as {
    onPointerDown?: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  } | undefined)?.onPointerDown;
  const [actionError, setActionError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  // Create Element: where the new element goes, a list under a search field,
  // in the menu panel when the menu mode is `window`, else on the page
  // (src/lib/openElementMenus.ts; SPEC_MENU_WINDOW.md, В3).
  const createSpec = useMemo(() => newElementSpec(tags, currentTag ?? null), [tags, currentTag]);
  const createMenu = useSpecMenu({
    spec: createSpec,
    act: (action) => createElementFromMenu(action),
    onOpenChange: onMenuOpenChange,
  });
  const createRef = useRef<HTMLButtonElement>(null);
  /** The picker's choice: the element is made, then the menu and the bar go.
   *  An element that could not be made keeps both, and the picker says why. */
  const createElementFromMenu = async (action: MenuAction): Promise<MenuAnswer> => {
    if (!onCreateElement || action.kind !== "widget" || action.action.kind !== "create_element") return { kind: "done" };
    const { collection, new_collection: create } = action.action;
    try {
      if (create && collection !== null) await onCreateChannelAndElement(state.payload, collection);
      else await onCreateElement(state.payload, collection ?? "");
    } catch (error) {
      return { kind: "failed", message: textSelectionErrorMessage(error) };
    }
    createMenu.hide();
    onDismiss();
    return { kind: "done" };
  };
  const barRef = useRef<HTMLDivElement | null>(null);
  const [barSize, setBarSize] = useState({
    width: TEXT_SELECTION_ACTION_BAR_FALLBACK_WIDTH_PX,
    height: TEXT_SELECTION_ACTION_BAR_HEIGHT_PX,
  });

  useLayoutEffect(() => {
    const node = barRef.current;
    if (!node) return undefined;
    const updateSize = () => {
      const rect = node.getBoundingClientRect();
      const width = rect.width > 0 ? rect.width : TEXT_SELECTION_ACTION_BAR_FALLBACK_WIDTH_PX;
      const height = rect.height > 0 ? rect.height : TEXT_SELECTION_ACTION_BAR_HEIGHT_PX;
      setBarSize((current) => (
        current.width === width && current.height === height
          ? current
          : { width, height }
      ));
    };
    updateSize();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(updateSize);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const placement = placeTextSelectionActionBar({
    anchorRect: state.anchorRect,
    toolbarWidth: barSize.width,
    toolbarHeight: barSize.height,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    safeBounds: state.safeBounds,
  });
  const style: CSSProperties = {
    left: placement.left,
    top: placement.top,
    transform: transform
      ? `translate3d(${transform.x}px, ${transform.y}px, 0)`
      : undefined,
  };

  const actionBar = (
    <div
      ref={barRef}
      className={cn(
        "fixed z-50 flex h-8 items-center gap-1 rounded-1 border border-border bg-popover px-1 text-popover-foreground shadow-sm",
        isDragging && "opacity-0",
      )}
      style={style}
      data-text-selection-action-bar=""
      onMouseDown={(event) => {
        event.preventDefault();
      }}
    >
      <Button
        ref={setNodeRef}
        type="button"
        variant="ghost"
        size="icon"
        {...attributes}
        {...listeners}
        onPointerDown={(event) => {
          setActiveMineTextSelectionDragPayload(state.payload);
          onInteractionStart();
          pointerListener?.(event);
        }}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        className="size-8 cursor-grab text-muted-foreground hover:text-foreground active:cursor-grabbing"
        aria-label="Drag selected text to a collection"
        title="Drag selected text to a collection"
      >
        <GripVertical className="size-[13px]" aria-hidden="true" />
      </Button>

      {onCreateElement && (
        <DropdownMenu
          open={createMenu.onPage}
          onOpenChange={(next) => {
            const button = createRef.current;
            if (!next || button === null) {
              createMenu.hide();
              return;
            }
            // Asked for now, in the input's handler (МО19).
            createMenu.show({
              rect: menuPlateOf(button).getBoundingClientRect(),
              opener: { kind: "plate" },
              byKey: lastInputIsKey(),
              contextMenu: false,
            });
          }}
          modal={false}
        >
          <DropdownMenuTrigger asChild>
            <Button
              ref={createRef}
              type="button"
              variant="default"
              size="xs"
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              // The picker is open in the panel: the button looks as it
              // does with its picker open on the page.
              {...(createMenu.inPanel ? { "data-state": "open", "aria-expanded": true } : {})}
            >
              <Plus className="size-[13px]" aria-hidden="true" />
              Create Element
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            widthRole={createSpec.role}
            className={menuSurfaceClass(createSpec.role)}
          >
            <MenuSpecView spec={createSpec} dispatch={createElementFromMenu} open={createMenu.onPage} />
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      {onDelete && (
        <Button
          type="button"
          variant="destructive"
          size="xs"
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          disabled={deleting}
          onClick={async () => {
            setDeleting(true);
            setActionError(null);
            onMenuOpenChange(true);
            try {
              await onDelete(state.payload);
            } catch (error) {
              setActionError(textSelectionErrorMessage(error));
            } finally {
              setDeleting(false);
              onMenuOpenChange(false);
            }
          }}
        >
          <Trash2 className="size-[13px]" aria-hidden="true" />
          Delete Text
        </Button>
      )}

      {actionError && <p role="alert" className="absolute top-full left-0 mt-1 rounded-1 border bg-popover p-2 text-sm text-destructive">{actionError}</p>}

      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Clear text selection"
        className="size-8 text-muted-foreground hover:text-foreground"
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        onClick={onDismiss}
      >
        <X className="size-[13px]" aria-hidden="true" />
      </Button>
    </div>
  );

  return createPortal(actionBar, document.body);
}

/// Force a fresh request for the same file: a retry that reuses the cached
/// failure is not a retry.
function textSelectionErrorMessage(error: unknown): string {
  if (error && typeof error === "object" && "kind" in error) {
    if (error.kind === "stale_selection") return "The note changed. Select the text again.";
    if (error.kind === "space_identity_in_cloud") return SPACE_IDENTITY_IN_CLOUD_TEXT;
    if (error.kind === "unsupported_selection_shape") return "This selection cannot be mapped safely to the note. Select a smaller text fragment.";
    if ("message" in error && typeof error.message === "string") return error.message;
  }
  return error instanceof Error ? error.message : "Could not complete this action. Please try again.";
}

/// The small preview drawn under the original while the original loads. Its
/// file may not be there yet (an element saved a moment ago): the backing then
/// hides and the frame keeps its loading look instead of the browser's
/// broken-image icon, and loads again once this element's preview is ready
/// (SPEC_THUMBNAILS.md, «Нет файла миниатюры»).
function DetailPreviewBacking({
  src: previewSrc,
  slug,
  className,
  onLoad,
}: {
  src: string;
  slug: string | null | undefined;
  className: string;
  onLoad: (image: HTMLImageElement) => void;
}) {
  const { src, missing, markMissing, markLoaded } = usePreviewFileRetry(previewSrc, slug);
  if (missing) return null;
  return (
    <img
      src={src}
      alt=""
      className={className}
      onLoad={(event) => {
        markLoaded();
        onLoad(event.currentTarget);
      }}
      onError={markMissing}
      loading="eager"
      draggable={false}
      aria-hidden="true"
      data-detail-preview-backing=""
    />
  );
}

function DetailImage({
  src,
  sourceWidth,
  sourceHeight,
  previewSrc,
  previewSlug = null,
  contentInCloud = false,
  mediaRef = null,
  mediaSource = null,
  alt,
  className,
  onOwnSize,
  onUnavailable,
  ...imgProps
}: {
  src: string;
  sourceWidth?: number | null;
  sourceHeight?: number | null;
  previewSrc: string | null;
  /// The element whose preview `previewSrc` is: a missing preview file loads
  /// again when this element's preview is ready.
  previewSlug?: string | null;
  /// Whether this file's contents are held in iCloud rather than on this Mac.
  contentInCloud?: boolean;
  /// The element's media reference, for asking the system about its download.
  mediaRef?: string | null;
  /// The source file the picture shows, as the element's preview names it: the
  /// element's window lands in the feed tile of the same file (SPEC_ELEMENT_PEEK.md,
  /// О10, п. 3).
  mediaSource?: string | null;
  alt: string;
  /// Called with the picture's own size when it replaces a recorded size of
  /// another proportion (Р6), so the content's width can follow the frame.
  onOwnSize?: (size: DetailMediaSize) => void;
  /// Called when the picture will not load and nothing stands in for it (no
  /// preview behind it, not held in iCloud): a caller that must not leave an
  /// empty frame removes it.
  onUnavailable?: () => void;
} & React.ImgHTMLAttributes<HTMLImageElement>) {
  const [originalReady, setOriginalReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Source geometry owns layout; loading changes pixels, never the box.
  // Legacy records without dimensions lock the first usable image geometry.
  // The one exception is a wrong size: when the original's own proportion
  // differs from the frame's, the frame takes the original's size (Р6, as a
  // video's frame does).
  const [recordedSize] = useState<DetailMediaSize | null>(() => detailMediaSize(sourceWidth, sourceHeight));
  const [size, setSize] = useState<DetailMediaSize | null>(recordedSize);
  // Two versions may load before the next render: the size they compare
  // with is the latest one set, not the one rendered.
  const sizeRef = useRef(size);
  // In the element's window a picture that loads while the window moves shows
  // once it rests (detailMotionGate.ts).
  const motionGate = useDetailMotionGate();
  const rememberSize = (image: HTMLImageElement, isOriginal: boolean) => {
    const natural = detailMediaSize(image.naturalWidth, image.naturalHeight);
    if (!natural) return;
    const current = sizeRef.current;
    // Only the original corrects a size: a preview's sides are rounded, and
    // a thin one would read as another proportion.
    if (current && (!isOriginal || sameMediaProportion(current, natural))) return;
    sizeRef.current = natural;
    motionGate.defer(() => {
      setSize(natural);
      // Past the check above a recorded size is always one being corrected.
      if (recordedSize) onOwnSize?.(natural);
    });
  };
  // Late like the element badge: a file that arrives quickly must not flash a
  // notice about waiting. See SPEC_CLOUD_STORAGE.md Х6, Х9.
  const [waited, setWaited] = useState(false);
  // The system's published download percent. Null until macOS reports one —
  // the indicator shows a number only when there is a real number to show.
  const [percent, setPercent] = useState<number | null>(null);
  // The index knows an element's media is in iCloud only while the element has no
  // preview (`content_in_cloud`); an element with one may still have its original
  // there. An original that has not arrived within the badge delay, or that
  // would not load, is asked about once, and the system's answer decides
  // (SPEC_CLOUD_STORAGE.md, «Отказ чтения»).
  const [cloudFound, setCloudFound] = useState(false);
  const inCloud = contentInCloud || cloudFound;

  useEffect(() => {
    setOriginalReady(false);
    setFailed(false);
    setAttempt(0);
    setPercent(null);
    setCloudFound(false);
  }, [src]);

  useEffect(() => {
    // Found by asking after the delay: the wait is already behind it.
    if (cloudFound) {
      setWaited(true);
      return;
    }
    setWaited(false);
    if (originalReady || !contentInCloud) return;
    const timer = window.setTimeout(() => setWaited(true), CLOUD_BADGE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [contentInCloud, cloudFound, originalReady, attempt, src]);

  /** Ask the system whether the original's contents are in iCloud. */
  const askWhetherInCloud = useCallback(async (): Promise<boolean> => {
    if (!mediaRef) return false;
    try {
      const { status } = await icloudDownloadProgress(mediaRef);
      return status === "downloading" || status === "not_downloaded";
    } catch {
      // An unreachable probe says nothing: the original is not known to be
      // in iCloud.
      return false;
    }
  }, [mediaRef]);

  useEffect(() => {
    if (contentInCloud || cloudFound || originalReady || failed || !mediaRef) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void askWhetherInCloud().then((found) => {
        if (!cancelled && found) setCloudFound(true);
      });
    }, CLOUD_BADGE_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [askWhetherInCloud, contentInCloud, cloudFound, originalReady, failed, mediaRef, src]);

  const requestedSrc = withRetry(src, attempt);
  const showDownloading = inCloud && !originalReady && !failed && waited;
  const showOffline = inCloud && failed;

  // While the waiting notice is visible, ask the system once a second what it
  // knows about the download. See SPEC_CLOUD_STORAGE.md Х4, Х9.
  useEffect(() => {
    if (!showDownloading || !mediaRef) return;
    let cancelled = false;
    const poll = () => {
      icloudDownloadProgress(mediaRef)
        .then((progress) => {
          if (cancelled) return;
          setPercent(progress.percent ?? null);
        })
        .catch(() => {
          // An unreachable probe keeps the numberless indicator.
        });
    };
    poll();
    const timer = window.setInterval(poll, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [showDownloading, mediaRef, attempt]);

  return (
    <DetailMediaFrame size={size} data-detail-image="" data-detail-media-source={mediaSource ?? undefined}>
      {previewSrc && !originalReady && (
        <DetailPreviewBacking
          src={previewSrc}
          slug={previewSlug}
          className={cn("block max-w-full rounded-0", className, size && DETAIL_MEDIA_FILL_CLASSES)}
          onLoad={(image) => rememberSize(image, false)}
        />
      )}
      <img
        key={requestedSrc}
        src={requestedSrc}
        alt={alt}
        className={cn(
          "block max-w-full rounded-0",
          className,
          previewSrc && !originalReady && "absolute inset-0",
          size && DETAIL_MEDIA_FILL_CLASSES,
        )}
        loading="lazy"
        draggable={false}
        {...imgProps}
        onLoad={async (event) => {
          const image = event.currentTarget;
          if (typeof image.decode === "function") {
            try { await image.decode(); }
            catch { setFailed(true); return; }
            if (!image.isConnected) return;
          }
          rememberSize(image, true);
          motionGate.defer(() => {
            setOriginalReady(true);
            setFailed(false);
          });
        }}
        onError={(e) => {
          // Contents held in iCloud is a state of the file, not a broken element:
          // it keeps its preview and says what happened.
          if (inCloud) {
            setFailed(true);
            return;
          }
          const image = e.currentTarget;
          const unavailable = () => {
            if (previewSrc) return;
            image.style.display = "none";
            onUnavailable?.();
          };
          // A picture that is not a file of the space (a link's page
          // picture) has nothing to ask about.
          if (!mediaRef) {
            unavailable();
            return;
          }
          void askWhetherInCloud().then((found) => {
            if (!found) {
              unavailable();
              return;
            }
            setCloudFound(true);
            setFailed(true);
          });
        }}
        style={previewSrc && !originalReady ? { opacity: 0 } : undefined}
      />

      {showDownloading && (
        <div
          className="absolute inset-x-0 bottom-0 flex items-center gap-2 bg-card/90 px-3 py-2"
          data-detail-cloud-state="downloading"
        >
          <CloudDownload className="size-[13px] text-muted-foreground" aria-hidden="true" />
          <span className="text-sm text-muted-foreground">
            {percent === null
              ? CLOUD_DOWNLOADING_LABEL
              : `${CLOUD_DOWNLOADING_LABEL} · ${Math.round(percent)}%`}
          </span>
        </div>
      )}

      {showOffline && (
        <div
          className="absolute inset-x-0 bottom-0 grid gap-1 bg-card/90 px-3 py-2"
          data-detail-cloud-state="offline"
        >
          <span className="text-sm text-muted-foreground">{CLOUD_OFFLINE_LABEL}</span>
          <div>
            <Button
              size="sm"
              onClick={() => {
                setFailed(false);
                setAttempt((previous) => previous + 1);
              }}
            >
              Try again
            </Button>
          </div>
        </div>
      )}
    </DetailMediaFrame>
  );
}

/**
 * The open element's one frame for a picture or a video (SPEC_FRONTEND.md,
 * «Раскладка открытого элемента», Р6). Once the medium's size is known the
 * frame takes its width and proportion (`detailMediaFrameStyle`) and the
 * medium fills it (`DETAIL_MEDIA_FILL_CLASSES`), so the medium's box is the
 * drawn picture: no bars, and a video's own controls no wider than it.
 */
function DetailMediaFrame({
  size,
  className,
  ...props
}: { size: DetailMediaSize | null } & Omit<HTMLAttributes<HTMLDivElement>, "style">) {
  return (
    <div
      className={cn("relative max-w-full overflow-hidden leading-none", className)}
      style={size ? detailMediaFrameStyle(size) : undefined}
      {...props}
    />
  );
}

/**
 * A video of the open element in the one media frame. The record's size draws
 * the frame from the start; without one, or when the video's own proportion
 * differs from the record's (a phone video turned by its rotation), the frame
 * takes the size the video reports with its metadata (Р6). A new source is a
 * new `<video>`: callers key it by `src`.
 *
 * The video plays from its file's own address only, however long its first
 * frame takes, and an error stays the player's own state: a read of the file
 * into memory can never play in the app, whose CSP refuses `fetch` of
 * `asset:` and has no `blob:` in `media-src` (SPEC_FEED_VIDEO.md, «Detail
 * surface»; a ten-minute video on 05.12.2026).
 */
function DetailVideo({
  src,
  recordedSize,
  mediaSource = null,
  controls = false,
  autoPlay = false,
  muted = false,
  loop = false,
}: {
  src: string;
  recordedSize: DetailMediaSize | null;
  /// The source file, as the element's preview names it (`DetailImage`).
  mediaSource?: string | null;
  controls?: boolean;
  autoPlay?: boolean;
  muted?: boolean;
  loop?: boolean;
}) {
  const [size, setSize] = useState<DetailMediaSize | null>(recordedSize);
  const motionGate = useDetailMotionGate();
  return (
    <DetailMediaFrame size={size} data-detail-video="" data-detail-media-source={mediaSource ?? undefined}>
      <video
        src={src}
        controls={controls}
        autoPlay={autoPlay}
        muted={muted}
        loop={loop}
        draggable={false}
        playsInline
        preload={autoPlay ? "auto" : "metadata"}
        className={cn(
          "block max-w-full rounded-0",
          size ? DETAIL_MEDIA_FILL_CLASSES : "h-auto max-h-[var(--detail-media-max-height)]",
        )}
        onLoadedMetadata={(event) => {
          const video = event.currentTarget;
          const own = detailMediaSize(video.videoWidth, video.videoHeight);
          if (!own) return;
          motionGate.defer(() => {
            setSize((current) => (current && sameMediaProportion(current, own) ? current : own));
          });
        }}
      />
    </DetailMediaFrame>
  );
}

/** Resolve a markdown image src to an asset URL. */
function resolveImageSrc(src: string, vaultPath: string): string {
  if (src.startsWith("http://") || src.startsWith("https://")) {
    return src;
  }
  return mediaUrl(vaultPath, src);
}

/** The element's main media file as its actions address it (МТ2.5): by the
 *  `file` property, or by the embed of the text that names it. That embed is
 *  the text's only one besides YouTube lines (МТ2.1, МТ2.9), so its place
 *  among the body's `![` is the first that is no such line: 0 in a note of
 *  one embed. */
function mediaAssetFromMediaRef(
  sourceSlug: string,
  mediaRef: string,
  mediaKind: MediaAssetRef["media_kind"],
  referenceKind: MediaAssetRef["reference_kind"],
  occurrenceIndex?: number,
): MediaAssetRef {
  return {
    source_slug: sourceSlug,
    media_ref: mediaRef,
    media_kind: mediaKind,
    reference_kind: referenceKind,
    occurrence_index: occurrenceIndex ?? null,
  };
}

function mediaAbsolutePath(vaultPath: string, mediaRef: string): string {
  return `${vaultPath.replace(/\/+$/, "")}/${mediaRef.replace(/^\/+/, "")}`;
}

function mediaStem(mediaRef: string): string {
  const fileName = mediaRef.split("/").pop() ?? mediaRef;
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

function mediaExtension(mediaRef: string): string {
  const fileName = mediaRef.split("/").pop() ?? mediaRef;
  const dot = fileName.lastIndexOf(".");
  return dot >= 0 && dot < fileName.length - 1 ? fileName.slice(dot + 1) : "";
}

function mediaAssetReferenceTitle(reference: DeleteMediaAssetPlan["referenced_by"][number]): string {
  return reference.display_title ?? reference.title ?? reference.fallback_label ?? reference.slug;
}

function isLocalMediaRef(src: string): boolean {
  const trimmed = src.trim();
  if (!trimmed || trimmed !== src) {
    return false;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith("/")) {
    return false;
  }
  if (trimmed.includes("\\") || trimmed.includes("\0")) {
    return false;
  }
  return trimmed.split("/").every((segment) => {
    return segment.length > 0 && segment !== "." && segment !== "..";
  });
}

function isExtractableLocalImage(src: string): boolean {
  if (!isLocalMediaRef(src)) {
    return false;
  }
  return /\.(avif|bmp|gif|heic|heif|jpe?g|png|tiff?|webp)$/i.test(src);
}

function selectionIntersectsNode(selection: Selection, node: Node): boolean {
  for (let i = 0; i < selection.rangeCount; i += 1) {
    const range = selection.getRangeAt(i);
    try {
      if (range.intersectsNode(node)) {
        return true;
      }
    } catch {
      if (node.contains(range.commonAncestorContainer)) {
        return true;
      }
    }
  }
  return false;
}

function firstSelectedMarkdownBlockNode(root: HTMLElement, selection: Selection): HTMLElement | null {
  const elements = root.querySelectorAll<HTMLElement>("[data-mine-md-start][data-mine-md-end]");
  for (const node of Array.from(elements)) {
    if (selectionIntersectsNode(selection, node)) {
      return node;
    }
  }
  return null;
}

function findFirstSelectedMarkdownBlockRange(
  root: HTMLElement,
  selection: Selection,
): { start: number; end: number } | null {
  const node = firstSelectedMarkdownBlockNode(root, selection);
  if (!node) return null;
  const start = Number(node.dataset.mineMdStart);
  const end = Number(node.dataset.mineMdEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return null;
  }
  return { start, end };
}

function firstSelectionClientRect(selection: Selection): DOMRect | null {
  for (let i = 0; i < selection.rangeCount; i += 1) {
    const range = selection.getRangeAt(i);
    const rect = Array.from(range.getClientRects())
      .find((item) => item.width > 0 || item.height > 0);
    if (rect) {
      return rect as DOMRect;
    }
  }
  return null;
}

/** Whether Escape at `target` belongs to something in the open element or over it
 *  rather than closing the element. */
function escapeStaysWith(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (
    target instanceof HTMLInputElement
    || target instanceof HTMLTextAreaElement
    || target instanceof HTMLSelectElement
    || target.isContentEditable
  ) {
    return true;
  }
  if (target.closest(
    "[data-image-preview-overlay], [data-radix-popper-content-wrapper], [role='menu'], [role='listbox']",
  )) {
    return true;
  }
  return isPanelButton(target) || isPanelRowItem(target);
}

/** The open element's menu chord from the command registry, rebinding
 *  included (SPEC_AUDIT_FIXES.md, Ф11). */
function isDetailCommandK(event: KeyboardEvent): boolean {
  return commandById("element-menu-open").matches?.(event) ?? false;
}

function shouldIgnoreDetailCommandK(event: KeyboardEvent): boolean {
  if (event.defaultPrevented) return true;
  const target = event.target;
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest("[data-image-preview-overlay]")) return true;
  const dialog = target.closest("[role='dialog']");
  return !!dialog && !(dialog as HTMLElement).hasAttribute("data-detail-root");
}
