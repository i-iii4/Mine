// What the sidebar's preview window shows over a collection's name
// (SPEC_ELEMENT_STATES.md, С7.12; user's decision of 15.11.2026): the window's
// second content, beside the element it shows over a thumbnail. Element-like: the
// preview's frame, 240 px wide; inside, a square grid of the collection's
// first elements, three to a row and three rows at most, tiles as the row's
// strip draws them; under it the collection's whole name and its number of
// elements, as an element's text. No buttons: it only shows.

import type { CSSProperties } from "react";
import { thumbnailUrlAtLevel } from "@/lib/assets";
import { SIDEBAR_PREVIEW_TILE_GAP_PX } from "@/lib/appLayout";
import {
  CONTENT_ELEMENT_SINGLE_LINE_HEIGHT_PX,
  CONTENT_ELEMENT_TITLE_CLASSES,
  EDGE_TEXT_SIDE_PX,
  elementTextGap,
  edgeTextBottom,
  edgeTextTop,
} from "@/lib/elementTypography";
import { cn } from "@/lib/utils";
import type { PreviewElement } from "@/types";
import { PreviewElementFrame } from "./FeedElement";
import {
  microPreviewFromPreviewElement,
  microPreviewImageClass,
  useMicroPreviewPicture,
  type MicroPreviewModel,
  type MicroPreviewPicture,
} from "./MicroPreviewThumbnail";

/** Three tiles to a row, three rows at most (user's decision of 15.11.2026). */
export const COLLECTION_PREVIEW_COLUMNS = 3;
export const COLLECTION_PREVIEW_MAX_ROWS = 3;
export const COLLECTION_PREVIEW_MAX_ELEMENTS = COLLECTION_PREVIEW_COLUMNS * COLLECTION_PREVIEW_MAX_ROWS;

/** A sidebar tile's face before its picture is in: the feed skeleton's fill. */
export const SIDEBAR_PREVIEW_TILE_FILL_CLASS = "bg-accent";

/** A sidebar tile's face: its fill until the picture is in, then a text
 *  thumb's `bg-card` fill with its ink (MicroPreviewThumbnail.tsx). The strip's
 *  tile and the collection's grid draw it so. */
export function sidebarTileFaceClass(preview: MicroPreviewModel, picture: MicroPreviewPicture): string {
  return preview.text && picture.loaded ? "bg-card" : SIDEBAR_PREVIEW_TILE_FILL_CLASS;
}

/** The first `limit` elements of a row's list that have a thumbnail, in the
 *  list's order. The list holds every element of the collection; only what is
 *  shown is walked. */
export function firstThumbnails(elements: readonly PreviewElement[], limit: number): PreviewElement[] {
  const shown: PreviewElement[] = [];
  for (const element of elements) {
    if (shown.length >= limit) break;
    if (element.hasThumb) shown.push(element);
  }
  return shown;
}

/** A collection as the window shows it. */
export interface CollectionPreviewContent {
  kind: "collection";
  /** The row it stands for: `all` or `tag:<name>`. */
  rowKey: string;
  name: string;
  count: number;
  /** The first elements with a thumbnail, at most nine. */
  elements: PreviewElement[];
  /** Tiles still on the way after them, as the strip's placeholders. */
  placeholders: number;
}

/**
 * What the window shows over a row's name, from what the strip already
 * holds (SPEC_SIDEBAR_STRIP.md, ЛМ1: every element of the collection with a
 * thumbnail, in its order): the first nine, and while the read has not
 * answered for the row or the space's previews are being built, a
 * placeholder for each element of the count not shown yet, as the strip
 * (ЛМ3). `null`: nothing to show, an empty collection; the window does not
 * open.
 */
export function collectionPreviewContent({
  rowKey,
  name,
  count,
  elements,
  previewsPending,
}: {
  rowKey: string;
  name: string;
  count: number;
  elements: readonly PreviewElement[] | undefined;
  previewsPending: boolean;
}): CollectionPreviewContent | null {
  if (count <= 0) return null;
  const shown = elements ? firstThumbnails(elements, COLLECTION_PREVIEW_MAX_ELEMENTS) : [];
  const placeholders = elements === undefined || previewsPending
    ? Math.max(0, Math.min(count, COLLECTION_PREVIEW_MAX_ELEMENTS) - shown.length)
    : 0;
  if (shown.length + placeholders === 0) return null;
  return { kind: "collection", rowKey, name, count, elements: shown, placeholders };
}

/** How many rows the grid takes: the tiles, three to a row. */
export function collectionPreviewRows(content: Pick<CollectionPreviewContent, "elements" | "placeholders">): number {
  return Math.ceil((content.elements.length + content.placeholders) / COLLECTION_PREVIEW_COLUMNS);
}

/** "1 element", "12 elements": «Element» is the product's name for an element
 *  (Open element, Find elements). */
export function collectionCountLabel(count: number): string {
  return `${count} ${count === 1 ? "element" : "elements"}`;
}

/** An element's picture in the grid. The grid's tile is twice the strip's 32 px
 *  and more: `micro` covers 32 logical pixels at double density, `zoom` up
 *  to 100 (SPEC_THUMBNAILS.md, «Уровни миниатюр»), so the tile takes `zoom`,
 *  for nine elements at most (П2). Its address keeps the strip's version marks. */
function gridPreview(element: PreviewElement): MicroPreviewModel {
  const preview = microPreviewFromPreviewElement(element);
  return { ...preview, url: thumbnailUrlAtLevel(preview.url, "zoom") };
}

const TILE_CLASS = "relative aspect-square overflow-hidden";

function CollectionPreviewTile({ element }: { element: PreviewElement }) {
  const preview = gridPreview(element);
  const picture = useMicroPreviewPicture(preview);
  return (
    <div
      className={cn(TILE_CLASS, sidebarTileFaceClass(preview, picture))}
      data-collection-preview-tile="element"
      data-thumb-edge=""
      data-micro-preview-state={picture.state}
    >
      {!picture.missing && (
        <img
          ref={picture.imageRef}
          src={picture.src}
          alt=""
          className={microPreviewImageClass(preview, true)}
          // The window lays its next content out unseen and waits for its
          // pictures (HoverPreviewWindow.tsx): a lazy image there never loads.
          decoding="async"
          draggable={false}
          onLoad={picture.onLoaded}
          onError={picture.onFailed}
        />
      )}
    </div>
  );
}

const GRID_STYLE: CSSProperties = {
  display: "grid",
  gridTemplateColumns: `repeat(${COLLECTION_PREVIEW_COLUMNS}, minmax(0, 1fr))`,
  gap: SIDEBAR_PREVIEW_TILE_GAP_PX,
  padding: EDGE_TEXT_SIDE_PX,
  paddingBottom: 0,
};

const SINGLE_LINE_STYLE: CSSProperties = { lineHeight: `${CONTENT_ELEMENT_SINGLE_LINE_HEIGHT_PX}px` };

/**
 * The collection's window content. The grid stands 8 px in from the frame,
 * as an element's text does (`EDGE_TEXT_SIDE_PX`), its tiles the strip's gap
 * apart (`SIDEBAR_PREVIEW_TILE_GAP_PX`); a short last row keeps to the left.
 * The name and the count are an element's title and its next line: the element's
 * type and colours, its gaps from the media above and to the frame's edge
 * (elementTypography.ts). The name is whole, on as many lines as it takes.
 */
export function CollectionHoverPreview({ content, width }: { content: CollectionPreviewContent; width: number }) {
  const placeholders = Array.from({ length: content.placeholders }, (_, index) => index);
  return (
    <PreviewElementFrame width={width} data-collection-preview={content.rowKey}>
      <div style={GRID_STYLE} data-collection-preview-grid="">
        {content.elements.map((element, index) => (
          <CollectionPreviewTile key={element.slug ?? `element-${index}`} element={element} />
        ))}
        {placeholders.map((index) => (
          <div
            key={`placeholder-${index}`}
            className={cn(TILE_CLASS, SIDEBAR_PREVIEW_TILE_FILL_CLASS)}
            data-collection-preview-tile="placeholder"
            data-thumb-edge=""
          />
        ))}
      </div>
      <div
        style={{
          paddingInline: EDGE_TEXT_SIDE_PX,
          paddingTop: edgeTextTop("title"),
          paddingBottom: edgeTextBottom("author"),
        }}
        data-collection-preview-caption=""
      >
        <p className={cn("break-words", CONTENT_ELEMENT_TITLE_CLASSES)} style={SINGLE_LINE_STYLE} data-collection-preview-name="">
          {content.name}
        </p>
        <p
          className="text-sm text-muted-foreground"
          style={{ ...SINGLE_LINE_STYLE, marginTop: elementTextGap("title", "author") }}
          data-collection-preview-count=""
        >
          {collectionCountLabel(content.count)}
        </p>
      </div>
    </PreviewElementFrame>
  );
}
