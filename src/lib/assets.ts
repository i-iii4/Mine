// Asset URL helpers for Tauri WebView.
// convertFileSrc transforms absolute file paths into asset:// URLs
// that the WebView can load securely.

import { convertFileSrc } from "@tauri-apps/api/core";
import { elementPicturesVersion } from "@/lib/pictureVersions";

/** The query parameter that carries the version of an element's pictures. */
const PICTURE_VERSION_PARAM = "pv";

export function fallbackThumbsRoot(vaultPath: string): string {
  return `${vaultPath}/.mine/cache/thumbs`;
}

/// A reduced level of a thumbnail, for surfaces that draw it small.
///
/// `micro` covers a 32-logical-pixel node or sidebar cell at double density;
/// `zoom` covers the graph's 100-pixel ceiling. Reading the full 640px file for
/// a 32px square costs four hundred times the decoded memory it needs.
export type ThumbLevel = "micro" | "zoom";

/** `url` with `key=value` added to its query. */
export function withQueryParam(url: string, key: string, value: string | number): string {
  return `${url}${url.includes("?") ? "&" : "?"}${key}=${value}`;
}

/// The address of a picture made from the element `slug`, carrying the version
/// of the element's pictures (`pictureVersions.ts`): the same address never
/// names two versions of a file within a page (SPEC_THUMBNAILS.md, «Адрес
/// картинки»).
function elementPictureUrl(path: string, slug: string): string {
  const version = elementPicturesVersion(slug);
  const url = convertFileSrc(path);
  return version ? withQueryParam(url, PICTURE_VERSION_PARAM, version) : url;
}

/// The element a derived preview belongs to, from the name the backend gives
/// it: `<slug>.jpg` for the primary preview, `<slug>.preview-<n>.jpg` for a
/// tile (`storage/preview_plan.rs`).
export function elementSlugOfPreviewPath(previewPath: string): string {
  return previewPath.replace(/\.jpg$/i, "").replace(/\.preview-\d+$/, "");
}

export function thumbnailUrl(thumbsRootPath: string, slug: string): string {
  return elementPictureUrl(`${thumbsRootPath}/${slug}.jpg`, slug);
}

export function thumbnailLevelUrl(
  thumbsRootPath: string,
  slug: string,
  level: ThumbLevel,
): string {
  return elementPictureUrl(`${thumbsRootPath}/${slug}.${level}.jpg`, slug);
}

/// The address of the same thumbnail at another level, its version marks
/// kept: a surface drawing an element larger than the strip does takes the level
/// its size needs (SPEC_THUMBNAILS.md, «Уровни миниатюр»).
export function thumbnailUrlAtLevel(url: string, level: ThumbLevel): string {
  return url.replace(/\.(?:micro|zoom)\.jpg(?=$|[?#])/, `.${level}.jpg`);
}

export function previewAssetUrl(thumbsRootPath: string, previewPath: string): string {
  return elementPictureUrl(`${thumbsRootPath}/${previewPath}`, elementSlugOfPreviewPath(previewPath));
}

/// The address of a request made after a failed one. The retry mark makes the
/// browser ask the file again instead of repeating the failure it may keep in
/// its memory cache.
export function withRetry(url: string, retry: number): string {
  if (retry <= 0) return url;
  return withQueryParam(url, "retry", retry);
}

export function mediaUrl(vaultPath: string, fileName: string): string {
  return convertFileSrc(`${vaultPath}/${fileName}`);
}

export function audioAssetUrl(audioPath: string): string {
  return convertFileSrc(audioPath);
}

export function domainFromUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Check that a URL uses a safe protocol (http/https). */
export function isSafeUrl(url: string): boolean {
  return url.startsWith("http://") || url.startsWith("https://");
}
