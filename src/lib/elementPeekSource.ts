// SPEC_ELEMENT_PEEK.md, О10, О11, О14: where an element and its picture
// stand on screen, read from the page for the open element's window (ElementPeek.tsx).
// The feed's elements are read from their frames (FeedElement.tsx); the graph's from
// the graph itself (elementPeek.ts, `registerPeekGraphSource`). The open element's
// own picture is read from the window's content (Detail.tsx, Р6).

import {
  coverPeekRect,
  intersectPeekRect,
  peekTileEdges,
  peekRectsOverlap,
  readPeekGraphSource,
  recordPeekInput,
  type PeekRect,
  type PeekSource,
  type PeekSourceGallery,
  type PeekSourceMedia,
  type PeekSourceTile,
} from "./elementPeek";

/** The feed's elements stand in its scroll (Grid.tsx). */
const FEED_ROOT_SELECTOR = "[data-grid-scroll]";

/** The graph's, on its canvas (GraphView.tsx). */
const GRAPH_ROOT_SELECTOR = "[data-graph-view]";

/** An element's frame in the feed, by its slug (FeedElement.tsx, `ElementFrame`). */
export function feedElementSelector(slug: string): string {
  // Inside a quoted attribute value only the quote and the backslash need
  // escaping.
  return `${FEED_ROOT_SELECTOR} [data-feed-element-frame][data-element-slug="${slug.replace(/["\\]/g, "\\$&")}"]`;
}

export function rectOf(node: Element): PeekRect {
  const box = node.getBoundingClientRect();
  return { x: box.left, y: box.top, width: box.width, height: box.height };
}

/** The pixel size an image or a video draws at, when it has one to draw. */
function drawnSize(node: Element): { width: number; height: number } | null {
  if (node instanceof HTMLImageElement) {
    return node.complete && node.naturalWidth > 0
      ? { width: node.naturalWidth, height: node.naturalHeight }
      : null;
  }
  if (node instanceof HTMLVideoElement) {
    return node.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && node.videoWidth > 0
      ? { width: node.videoWidth, height: node.videoHeight }
      : null;
  }
  return null;
}

/** Whether a picture of the element is drawn on screen now: laid out, shown,
 *  loaded. */
function painted(node: HTMLImageElement | HTMLVideoElement): boolean {
  const box = node.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return false;
  const style = getComputedStyle(node);
  if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") return false;
  return drawnSize(node) !== null;
}

/** Several pictures of an element that is no gallery drawn into one canvas as
 *  the feed shows them inside `clip`, each covering its own box. */
function compositeOf(pictures: readonly (HTMLImageElement | HTMLVideoElement)[], clip: PeekRect): HTMLCanvasElement | null {
  const ratio = window.devicePixelRatio || 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(clip.width * ratio));
  canvas.height = Math.max(1, Math.round(clip.height * ratio));
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.scale(ratio, ratio);
  for (const picture of pictures) {
    const size = drawnSize(picture);
    if (!size) continue;
    const box = rectOf(picture);
    const cover = coverPeekRect(box, size.width, size.height);
    context.save();
    context.beginPath();
    context.rect(box.x - clip.x, box.y - clip.y, box.width, box.height);
    context.clip();
    context.drawImage(picture, cover.x - clip.x, cover.y - clip.y, cover.width, cover.height);
    context.restore();
  }
  return canvas;
}

/** The longest side a canvas picture is drawn at, in device pixels. */
const MEDIA_CANVAS_MAX_PX = 2048;

/** Draws `drawable` into a new canvas at its own size, no larger than
 *  `MEDIA_CANVAS_MAX_PX` on its longest side: a picture to carry, whole in the
 *  frame it is put on the page in. */
export function drawnPeekPicture(drawable: CanvasImageSource, naturalWidth: number, naturalHeight: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, MEDIA_CANVAS_MAX_PX / Math.max(naturalWidth, naturalHeight, 1));
  canvas.width = Math.max(1, Math.round(naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(naturalHeight * scale));
  canvas.getContext("2d")?.drawImage(drawable, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** The clip of an element's media slot: the part the element shows now (a lifted
 *  element shows less of it, SPEC_ELEMENT_STATES.md, С8). */
function slotClipOf(slot: HTMLElement): PeekRect {
  const slotRect = rectOf(slot);
  const lift = slot.querySelector("[data-element-lift='window']");
  return lift ? intersectPeekRect(slotRect, rectOf(lift)) : slotRect;
}

/** A gallery element's media (FeedElement.tsx, `GalleryTiles`): its slot's shown part,
 *  corner and seams, and every tile the element shows any part of, with its
 *  picture drawn, as the tile crops it (О10, п. 3). A tile the lifted element
 *  hides whole is none of them: it shows with the window's content. Null
 *  for an element that is no gallery. */
function feedElementGallery(slot: HTMLElement): PeekSourceGallery | null {
  const tiles = [...slot.querySelectorAll<HTMLElement>("[data-element-media-tile]")];
  const grid = tiles[0]?.parentElement;
  if (!grid) return null;
  const clip = slotClipOf(slot);
  // The seams between the tiles, from the whole tiles, the lifted element's
  // hidden part included: a seam it hides lies outside its shown part.
  const edges = peekTileEdges(tiles.map(rectOf));
  const shown: PeekSourceTile[] = [];
  // Each tile's index among the shown ones, for the tiles across a seam.
  const shownIndex = new Map<number, number>();
  for (const [index, tile] of tiles.entries()) {
    const source = tile.dataset.elementMediaSource;
    const tileClip = intersectPeekRect(clip, rectOf(tile));
    const picture = tile.querySelector("img");
    if (!source || tileClip.width <= 0 || tileClip.height <= 0 || !picture || !painted(picture)) continue;
    // `painted` kept only pictures that have a size.
    const size = drawnSize(picture)!;
    // The element's own file to carry, shown in the frame it is put on the
    // page in, not when a scroll would reach it.
    const copy = picture.cloneNode() as HTMLImageElement;
    copy.loading = "eager";
    copy.decoding = "sync";
    // A seam the lift hides is no edge of the shown part.
    const shownEdges = (edges[index] ?? []).filter(({ side }) => (
      side === "left" ? tileClip.x > clip.x
        : side === "right" ? tileClip.x + tileClip.width < clip.x + clip.width
          : side === "top" ? tileClip.y > clip.y
            : tileClip.y + tileClip.height < clip.y + clip.height
    ));
    shownIndex.set(index, shown.length);
    shown.push({
      source,
      edges: shownEdges,
      clip: tileClip,
      image: coverPeekRect(rectOf(picture), size.width, size.height),
      picture: copy,
      naturalWidth: size.width,
      naturalHeight: size.height,
    });
  }
  for (const tile of shown) {
    tile.edges = tile.edges.map((edge) => ({
      ...edge,
      across: edge.across.map((index) => shownIndex.get(index) ?? -1).filter((index) => index >= 0),
    }));
  }
  return {
    clip,
    seams: getComputedStyle(grid).backgroundColor,
    tiles: shown,
  };
}

/** A feed element's picture that is no gallery: the part of its media slot the
 *  element shows now and the whole picture as the slot crops it
 *  (`object-cover`). */
function feedElementMedia(slot: HTMLElement): PeekSourceMedia | null {
  const clip = slotClipOf(slot);
  if (clip.width <= 0 || clip.height <= 0) return null;
  const pictures = [...slot.querySelectorAll<HTMLImageElement | HTMLVideoElement>("img, video")].filter(painted);
  if (pictures.length === 0) return null;
  if (pictures.length === 1) {
    const picture = pictures[0]!;
    // `painted` kept only pictures that have a size.
    const size = drawnSize(picture)!;
    return {
      drawable: picture,
      naturalWidth: size.width,
      naturalHeight: size.height,
      clip,
      image: coverPeekRect(rectOf(picture), size.width, size.height),
      composite: false,
    };
  }
  const canvas = compositeOf(pictures, clip);
  if (!canvas) return null;
  return {
    drawable: canvas,
    naturalWidth: canvas.width,
    naturalHeight: canvas.height,
    clip,
    image: clip,
    composite: true,
  };
}

/** The line a feed element draws under its media, the frame's line mirrored
 *  there (global.css, `[data-element-media-outline]`): the row its bottom edge,
 *  all of it the element shows, stands on, and its colour, as the element has
 *  them. */
function feedElementUnderline(frame: HTMLElement): { y: number; height: number; colour: string } | null {
  const ring = frame.querySelector<HTMLElement>("[data-element-media-outline]");
  if (!ring) return null;
  const rect = rectOf(ring);
  const style = getComputedStyle(ring);
  const height = Number.parseFloat(style.borderBottomWidth);
  if (rect.width <= 0 || !(height > 0)) return null;
  return { y: rect.y + rect.height - height, height, colour: style.borderBottomColor };
}

/** A feed element's text part (FeedElement.tsx, `ElementTextStack`), copied to be
 *  carried with the window's frame: the element's title and text come back
 *  with the element as the window lands, not at once after it (О11, п. 2). The
 *  copy is no lift and holds no line under the media: the window draws
 *  that line itself. */
function feedElementText(frame: HTMLElement): { node: HTMLElement; rect: PeekRect } | null {
  const text = frame.querySelector<HTMLElement>("[data-element-lift='text']");
  if (!text) return null;
  const rect = intersectPeekRect(rectOf(text), rectOf(frame));
  if (rect.width <= 0 || rect.height <= 0) return null;
  const copy = text.cloneNode(true) as HTMLElement;
  for (const ring of copy.querySelectorAll("[data-element-media-outline]")) ring.remove();
  for (const node of [copy, ...copy.querySelectorAll<HTMLElement>("[data-element-lift]")]) node.removeAttribute("data-element-lift");
  Object.assign(copy.style, { width: `${rectOf(text).width}px`, transform: "none" });
  copy.setAttribute("aria-hidden", "true");
  return { node: copy, rect: rectOf(text) };
}

/** A feed element as the window grows out of it: its frame, its corner, the
 *  element's fill, its picture or its gallery, and the line under them. */
export function readFeedPeekSource(frame: HTMLElement): PeekSource {
  const radius = Number.parseFloat(getComputedStyle(frame).borderTopLeftRadius);
  const slot = frame.querySelector<HTMLElement>("[data-element-media-clip]");
  const gallery = slot ? feedElementGallery(slot) : null;
  const media = slot && !gallery ? feedElementMedia(slot) : null;
  const underline = media || gallery ? feedElementUnderline(frame) : null;
  const text = feedElementText(frame);
  return {
    rect: rectOf(frame),
    radius: Number.isFinite(radius) ? radius : 0,
    fill: "var(--card)",
    media,
    ...(gallery ? { gallery } : {}),
    ...(underline ? { underline } : {}),
    ...(text ? { text } : {}),
  };
}

/** `source` as a person sees it in the right part `area`: null when none of it
 *  is on screen, and with `coveredTo` when the page's top row covers part of
 *  it. The right part starts at the top of that row, over the feed or the
 *  graph (`root`), which starts under it, under both rows when there are two
 *  (SPEC_NARROW_WINDOW.md, У10). */
function seenPeekSource(source: PeekSource, root: Element | null, area: PeekRect): PeekSource | null {
  const top = root ? Math.max(area.y, rectOf(root).y) : area.y;
  const seen = { ...area, y: top, height: Math.max(0, area.y + area.height - top) };
  if (!peekRectsOverlap(source.rect, seen)) return null;
  return source.rect.y < top ? { ...source, coveredTo: top } : source;
}

/** Where the element `slug` stands, if any of it is on screen in the right
 *  part `area` (which lies over the feed, not round it): in the feed, else
 *  on the graph. */
export function findPeekSource(area: HTMLElement, slug: string): PeekSource | null {
  const areaRect = rectOf(area);
  const page = area.ownerDocument;
  const frame = page.querySelector<HTMLElement>(feedElementSelector(slug));
  if (frame) {
    const source = seenPeekSource(readFeedPeekSource(frame), frame.closest(FEED_ROOT_SELECTOR), areaRect);
    if (source) return source;
  }
  const graph = readPeekGraphSource(slug);
  return graph && seenPeekSource(graph, page.querySelector(GRAPH_ROOT_SELECTOR), areaRect);
}

/** The open element's picture in the window's content: its one media frame
 *  (Р6), the first in the article column. */
export function detailPeekMediaFrame(content: HTMLElement): HTMLElement | null {
  return content.querySelector<HTMLElement>(
    "[data-detail-article-column] :is([data-detail-image], [data-detail-video])",
  );
}

/** Every media frame of the open element in the article column, in the
 *  article's order, with the file each shows as the element's preview names it
 *  (Detail.tsx, `data-detail-media-source`). */
export function detailPeekMediaFrames(content: HTMLElement): { frame: HTMLElement; source: string | null }[] {
  return [...content.querySelectorAll<HTMLElement>(
    "[data-detail-article-column] :is([data-detail-image], [data-detail-video])",
  )].map((frame) => ({ frame, source: frame.dataset.detailMediaSource ?? null }));
}

/** What draws the picture of an open element's media frame now: the original,
 *  else the preview under it, else the video. */
export function detailPeekDrawable(
  frame: HTMLElement,
): { drawable: CanvasImageSource; width: number; height: number } | null {
  for (const node of frame.querySelectorAll<HTMLImageElement | HTMLVideoElement>("img, video")) {
    const size = drawnSize(node);
    if (size && getComputedStyle(node).opacity !== "0") return { drawable: node, ...size };
  }
  return null;
}

/** Hears every press and key of the page, before anything takes it, and
 *  remembers the last one for the next opening (О10): a press on a feed element
 *  or on the graph grows the window out of that element, a key anywhere stands
 *  it at once (SPEC_MOTION_LEVELS.md, ОУ1). Returns the function that
 *  stops. */
export function listenPeekInput(): () => void {
  const nodeOf = (target: EventTarget | null) => (target instanceof Element ? target : null);
  const handlePointer = (event: PointerEvent) => {
    const target = nodeOf(event.target);
    recordPeekInput({
      kind: "pointer",
      at: performance.now(),
      feedElementSlug: target
        ?.closest(`${FEED_ROOT_SELECTOR} [data-feed-element-frame][data-element-slug]`)
        ?.getAttribute("data-element-slug") ?? null,
      onGraph: target?.closest("[data-graph-view]") != null,
    });
  };
  const handleKey = () => {
    recordPeekInput({ kind: "key", at: performance.now(), feedElementSlug: null, onGraph: false });
  };
  window.addEventListener("pointerdown", handlePointer, true);
  window.addEventListener("keydown", handleKey, true);
  return () => {
    window.removeEventListener("pointerdown", handlePointer, true);
    window.removeEventListener("keydown", handleKey, true);
  };
}
