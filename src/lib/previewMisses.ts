// How often a preview file was asked for and was not there
// (SPEC_THUMBNAILS.md, «Предел повторов отсутствующего файла», 26.11.2026).
//
// A surface asks a missing preview file again when the element's preview is
// announced ready (`thumb:updated`) or after its own short retries. Nothing
// bounded that: an index that names a file at another path than the one on
// disk sent the same address again at every announcement, and the
// announcements kept coming. After `MAX_PREVIEW_MISSES` failed loads of one
// address the surfaces keep their fill for it and ask it no more; a new
// address (the preview named anew, another element) is asked as always, and a
// load that succeeds forgets the count of its address.

/** Failed loads of one address after which it is not asked again. A preview
 *  being built settles in one or two announcements; five leave room for a
 *  slow one. */
export const MAX_PREVIEW_MISSES = 5;

const misses = new Map<string, number>();

/** The address of a preview file, without the marks that only defeat caches
 *  (`?v=`, `retry=`): asking again with a new mark is asking the same file. */
export function previewAddress(url: string): string {
  return url.split(/[?#]/, 1)[0] ?? url;
}

/** A load of `url` failed; returns the count of its address. */
export function notePreviewMiss(url: string): number {
  const address = previewAddress(url);
  const count = (misses.get(address) ?? 0) + 1;
  misses.set(address, count);
  return count;
}

/** A load of `url` succeeded: its address is asked again freely. */
export function notePreviewLoaded(url: string): void {
  misses.delete(previewAddress(url));
}

/** Whether the address of `url` failed `MAX_PREVIEW_MISSES` times. */
export function previewGivenUp(url: string): boolean {
  return (misses.get(previewAddress(url)) ?? 0) >= MAX_PREVIEW_MISSES;
}

/** Forget every count: tests start from none. */
export function forgetPreviewMisses(): void {
  misses.clear();
}
