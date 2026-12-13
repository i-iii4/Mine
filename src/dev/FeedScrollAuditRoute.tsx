import { useEffect, useMemo } from "react";
import { ChromeRow, ChromeShell } from "@/components/ChromeRow";
import { Grid } from "@/components/Grid";
import { appliedTopRowMaterial } from "@/lib/topRowMaterial";
import type { LightElement } from "@/types";

declare global {
  interface Window {
    __MINE_FEED_SCROLL_AUDIT_ROUTE__?: {
      elementCount: number;
      mountedAtMs: number;
    };
  }
}

const AUDIT_ELEMENT_COUNT = 720;
const AUDIT_VAULT_PATH = "/tmp/mine-feed-scroll-audit";
const AUDIT_SAVED_AT = "2026-05-24T00:00:00.000Z";
const AUDIT_MEDIA_ASSETS = [
  "/feed-scroll-audit/audit-0.svg",
  "/feed-scroll-audit/audit-1.svg",
  "/feed-scroll-audit/audit-2.svg",
  "/feed-scroll-audit/audit-3.svg",
  "/feed-scroll-audit/audit-4.svg",
  "/feed-scroll-audit/audit-5.svg",
];
const AUDIT_SOURCE_ASSETS = Array.from(
  { length: AUDIT_MEDIA_ASSETS.length },
  (_, index) => `/__mine_forbidden_source__/original-${index}.png`,
);

const auditBodies = [
  "A compact article element with enough text to exercise normal feed wrapping and line-height measurement.",
  "A taller research note. It uses repeated prose, different word lengths and predictable text so the audit route produces real masonry height variation without loading source media.",
  "A dense clipping preview that should stay readable while the scrollport jumps across the generated feed. The element is intentionally text-only: the audit target is layout and paint readiness, not asset fidelity.",
  "Short reference.",
  "A long-form element. The paragraph is deliberately expanded to create a deeper masonry slot and to ensure the viewport has a mix of small, medium and tall elements during aggressive scroll jumps. This mirrors real collection feeds where article previews and media elements interleave with different heights.",
];

function makeAuditPreviewManifest(index: number): string | null {
  if (index % 3 === 1) return null;
  const tileCount = index % 4 === 0 ? 4 : 2;
  const tiles = Array.from({ length: tileCount }, (_, tileIndex) => {
    const assetIndex = (index + tileIndex) % AUDIT_MEDIA_ASSETS.length;
    return {
      source_path: AUDIT_SOURCE_ASSETS[assetIndex]!,
      preview_path: AUDIT_MEDIA_ASSETS[assetIndex]!,
      width: 960,
      height: 960,
      // Collage tiles are cropped into fixed slots, so the artifact is square
      // regardless of the source shape.
      preview_width: 320,
      preview_height: 320,
      is_video: false,
      is_video_poster: false,
    };
  });

  return JSON.stringify({
    kind: "composite",
    primary_preview_path: tiles[0]?.preview_path ?? null,
    width: 960,
    height: 960,
    preview_width: 640,
    preview_height: 640,
    tiles,
    overflow_count: 0,
  });
}

/// A single-media element whose source geometry contradicts its artifact
/// geometry. Layout must follow the artifact; a surface that derives its width
/// from a height reserved by some other ratio collapses away from the element
/// edge, which the audit measures.
function makeRatioMismatchElement(index: number): LightElement {
  const id = 100_000 + index;
  return {
    id,
    slug: `feed-scroll-audit-ratio-${id}`,
    element_kind: "media",
    title: null,
    content_heading: null,
    display_title: null,
    fallback_label: `Ratio mismatch ${index + 1}`,
    url: null,
    media_file: AUDIT_MEDIA_ASSETS[index % AUDIT_MEDIA_ASSETS.length]!,
    thumbnail: null,
    saved_at: AUDIT_SAVED_AT,
    width: 800,
    height: 1200,
    author: null,
    body: "",
    preview_text: null,
    first_image: null,
    media_urls: null,
    media_dimensions: null,
    preview_manifest: JSON.stringify({
      kind: "media",
      primary_preview_path: AUDIT_MEDIA_ASSETS[index % AUDIT_MEDIA_ASSETS.length]!,
      // Source claims one shape...
      width: 1200,
      height: 800,
      // ...the artifact on disk is another. The element follows the artifact.
      preview_width: 400,
      preview_height: 600,
      tiles: [],
      overflow_count: 0,
    }),
    feed_playback: null,
    search_match: null,
  collections: [],
  };
}

/// An article element carrying a single image whose source geometry contradicts
/// its artifact geometry.
///
/// The media element above covers the same disagreement for `element_kind: media`.
/// This one covers the path that used to read the source instead: an article
/// laid out from a 1200×800 original while painting a 400×600 preview is
/// cropped by its own element, and the crop looks deliberate.
function makeArticleRatioMismatchElement(index: number): LightElement {
  const id = 300_000 + index;
  const asset = AUDIT_MEDIA_ASSETS[index % AUDIT_MEDIA_ASSETS.length]!;
  const source = AUDIT_SOURCE_ASSETS[index % AUDIT_SOURCE_ASSETS.length]!;
  return {
    id,
    slug: `feed-scroll-audit-article-ratio-${id}`,
    element_kind: "article",
    title: `Article ratio mismatch ${index + 1}`,
    content_heading: null,
    display_title: null,
    fallback_label: `Article ratio mismatch ${index + 1}`,
    url: `https://example.test/feed-scroll-audit/article-ratio/${id}`,
    media_file: null,
    thumbnail: null,
    saved_at: AUDIT_SAVED_AT,
    width: null,
    height: null,
    author: null,
    body: "An article whose preview is a different shape than its original.",
    preview_text: "An article whose preview is a different shape than its original.",
    first_image: source,
    media_urls: JSON.stringify([source]),
    media_dimensions: JSON.stringify({ [source]: [1200, 800] }),
    preview_manifest: JSON.stringify({
      kind: "image",
      primary_preview_path: asset,
      // Source claims one shape...
      width: 1200,
      height: 800,
      // ...the artifact on disk is another. The element follows the artifact.
      preview_width: 400,
      preview_height: 600,
      tiles: [
        {
          source_path: source,
          preview_path: asset,
          width: 1200,
          height: 800,
          preview_width: 400,
          preview_height: 600,
          is_video: false,
          is_video_poster: false,
        },
      ],
      overflow_count: 0,
    }),
    feed_playback: null,
    search_match: null,
  collections: [],
  };
}

/// An article element whose artifact exists but has never been measured.
///
/// The state every preview written before the manifest carried geometry was
/// in, and the one branch no other fixture reaches — all of them are measured.
/// It is here to hold the layout and the surface to the same placeholder: the
/// height the grid reserves and the ratio the surface paints must be the same
/// shape, or the element is cropped or padded by its own frame.
function makeUnmeasuredArticleElement(index: number): LightElement {
  const id = 400_000 + index;
  const asset = AUDIT_MEDIA_ASSETS[index % AUDIT_MEDIA_ASSETS.length]!;
  const source = AUDIT_SOURCE_ASSETS[index % AUDIT_SOURCE_ASSETS.length]!;
  return {
    id,
    slug: `feed-scroll-audit-unmeasured-${id}`,
    element_kind: "article",
    title: `Unmeasured artifact ${index + 1}`,
    content_heading: null,
    display_title: null,
    fallback_label: `Unmeasured artifact ${index + 1}`,
    url: `https://example.test/feed-scroll-audit/unmeasured/${id}`,
    media_file: null,
    thumbnail: null,
    saved_at: AUDIT_SAVED_AT,
    width: null,
    height: null,
    author: null,
    body: "An article whose preview exists but was never measured.",
    preview_text: "An article whose preview exists but was never measured.",
    first_image: source,
    media_urls: JSON.stringify([source]),
    media_dimensions: null,
    preview_manifest: JSON.stringify({
      kind: "image",
      primary_preview_path: asset,
      width: 1200,
      height: 800,
      // No preview_width / preview_height anywhere: the artifact is on disk
      // and its shape is unrecorded.
      tiles: [
        {
          source_path: source,
          preview_path: asset,
          width: 1200,
          height: 800,
          is_video: false,
          is_video_poster: false,
        },
      ],
      overflow_count: 0,
    }),
    feed_playback: null,
    search_match: null,
  collections: [],
  };
}

function makeAuditElement(index: number): LightElement {
  if (index % 37 === 5) return makeRatioMismatchElement(index);
  if (index % 37 === 11) return makeArticleRatioMismatchElement(index);
  if (index % 37 === 17) return makeUnmeasuredArticleElement(index);
  const id = 100_000 + index;
  const metadataOnlyLink = index % 23 === 0;
  const body = metadataOnlyLink ? "" : auditBodies[index % auditBodies.length];
  const previewManifest = metadataOnlyLink
    ? JSON.stringify({
        kind: "text",
        primary_preview_path: null,
        width: null,
        height: null,
        tiles: [],
        overflow_count: 0,
      })
    : makeAuditPreviewManifest(index);
  const repeatedBody = Array.from(
    { length: 1 + (index % 4) },
    (_, partIndex) => `${body} Segment ${partIndex + 1}.`,
  ).join(" ").trim();

  return {
    id,
    slug: metadataOnlyLink
      ? `feed-scroll-audit-link-${id}`
      : `feed-scroll-audit-${id}`,
    element_kind: metadataOnlyLink ? "link" : "article",
    title: metadataOnlyLink ? `AI 2027 link ${index + 1}` : `Feed scroll audit ${index + 1}`,
    content_heading: null,
    display_title: null,
    fallback_label: metadataOnlyLink ? `AI 2027 link ${index + 1}` : `Feed scroll audit ${index + 1}`,
    url: `https://example.test/feed-scroll-audit/${id}`,
    media_file: null,
    thumbnail: null,
    saved_at: AUDIT_SAVED_AT,
    width: null,
    height: null,
    author: index % 3 === 0 ? "Mine audit" : null,
    body: repeatedBody,
    preview_text: metadataOnlyLink ? null : repeatedBody,
    first_image: !metadataOnlyLink && previewManifest ? AUDIT_SOURCE_ASSETS[index % AUDIT_SOURCE_ASSETS.length]! : null,
    media_urls: !metadataOnlyLink && previewManifest ? JSON.stringify(AUDIT_SOURCE_ASSETS.slice(0, 2)) : null,
    media_dimensions: !metadataOnlyLink && previewManifest
      ? JSON.stringify(Object.fromEntries(AUDIT_SOURCE_ASSETS.map((asset) => [asset, [960, 960]])))
      : null,
    preview_manifest: previewManifest,
    feed_playback: null,
    search_match: null,
  collections: [],
  };
}

function noop() {
  return undefined;
}

/** The audit's feed: the production grid over the generated elements. */
export function FeedScrollAuditGrid() {
  const elements = useMemo(
    () => Array.from({ length: AUDIT_ELEMENT_COUNT }, (_, index) => makeAuditElement(index)),
    [],
  );

  useEffect(() => {
    window.__MINE_FEED_SCROLL_AUDIT_ROUTE__ = {
      elementCount: elements.length,
      mountedAtMs: performance.now(),
    };
    return () => {
      delete window.__MINE_FEED_SCROLL_AUDIT_ROUTE__;
    };
  }, [elements.length]);

  return (
    <Grid
      elements={elements}
      vaultPath={AUDIT_VAULT_PATH}
      thumbsRootPath=""
      tags={[]}
      currentTag={undefined}
      scrollToTop={0}
      keyboardNavigationDisabled
      heightDriftAuditMode
      onElementClick={noop}
      onToggleTag={noop}
      onCreateAndAssign={noop}
      onLoadElementTags={async () => new Map()}
      onBatchSetTag={noop}
      onCreateAndAssignBatch={noop}
      onPrepareDeleteSelectedElements={async (slugs) => ({ slugs, markdown_files: [], unused_media: [], shared_media: [] })}
      onDeleteSelectedElements={async () => undefined}
      onMergeSelectedElements={noop}
      onRequestRename={noop}
      onRequestDelete={noop}
    />
  );
}

export function FeedScrollAuditRoute() {
  // Under the glass row the feed scrolls under the page's row, as in the app
  // (SPEC_GLASS_ROW.md, СР16): the route stands the row over it, with the
  // app's markup (App.tsx), when the page draws that material.
  if (appliedTopRowMaterial() === "glass") {
    return (
      <ChromeShell topEdge={false} data-feed-scroll-audit-route="">
        <ChromeRow as="header" separator="bottom" data-top-row-surface="" data-glass-row="">
          <div className="relative flex h-full min-w-0 flex-1 items-center" data-glass-row-pane="feed" data-top-row-surface="">
            <span aria-hidden="true" data-glass-row-material="" />
          </div>
        </ChromeRow>
        <div className="relative flex min-h-0 flex-1">
          <main className="relative isolate min-h-0 flex-1 overflow-hidden" data-below-top-row="">
            <div className="relative h-full" data-main-below-rows="">
              <FeedScrollAuditGrid />
            </div>
          </main>
        </div>
      </ChromeShell>
    );
  }
  return (
    <main
      className="h-screen w-screen overflow-hidden bg-background text-foreground"
      data-feed-scroll-audit-route=""
    >
      <FeedScrollAuditGrid />
    </main>
  );
}
