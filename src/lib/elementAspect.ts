// Cropping policy for feed media elements — the single place that decides whether
// a graphic is shown whole or cropped.
//
// An element's shape follows the artifact the feed paints. Ordinary photographs,
// portrait and landscape alike, are shown whole: cropping them buys nothing and
// loses the picture. Only genuinely extreme frames — panoramas and scroll-like
// screenshots — are clamped, because letting them through would hand one element
// the whole viewport or squash it into a strip.
//
// Contract: SPEC_ELEMENT_MEDIA_GEOMETRY.md.

/// The envelope a media slot takes while its artifact's geometry is unknown.
///
/// Deterministic, and marked in the markup as provisional so it reads as a
/// state rather than a measurement. Deliberately not square: a square is a
/// plausible-looking proportion, so using it here would pass off ignorance as
/// a fact — exactly what `SPEC_ELEMENT_MEDIA_GEOMETRY.md` forbids. A slot this
/// shape is visibly a placeholder, and one `thumb:updated` replaces it.
///
/// Width over height, like every other ratio here: `16 / 9` is the landscape
/// slot, `9 / 16` would be its portrait mirror. Both the height reserved by
/// the layout and the ratio painted on the surface read this one constant,
/// because the whole point of a provisional envelope is that the two agree —
/// they did not, and disagreed by a factor of three.
export const PROVISIONAL_MEDIA_ASPECT = 16 / 9;

/// The envelope a media slot takes while its artifact is not measured: the
/// shape its element's row declares (`width` and `height`, written by the note
/// or found by the indexer), clamped like any media, or the provisional shape
/// when the row declares none (SPEC_ELEMENT_MEDIA_GEOMETRY.md, «Пропорция
/// конверта из заметки», user's decision of 08.10.2026). Still a provisional
/// state: the measured artifact redraws the element. The height the layout
/// reserves and the shape the surface paints both read it here.
export function provisionalMediaAspect(declaredAspectRatio: number | null): number {
  return declaredAspectRatio === null ? PROVISIONAL_MEDIA_ASPECT : clampElementAspect(declaredAspectRatio);
}

/// Tallest shape an element may take: height at most twice its width.
export const MIN_ELEMENT_ASPECT = 1 / 2;
/// Widest shape an element may take: width at most twice its height.
export const MAX_ELEMENT_ASPECT = 2 / 1;

/// Clamp an artifact's aspect ratio into the range an element may render.
///
/// Returns the ratio unchanged when it is already inside the range, which is
/// the case where the image is shown whole.
export function clampElementAspect(aspectRatio: number): number {
  if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) return 1;
  return Math.min(MAX_ELEMENT_ASPECT, Math.max(MIN_ELEMENT_ASPECT, aspectRatio));
}

/// Whether rendering at `clampElementAspect(aspectRatio)` crops the graphic.
///
/// Cropping is a consequence of the clamp and of nothing else: inside the range
/// the artifact fills its slot exactly.
export function elementAspectCrops(aspectRatio: number): boolean {
  if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) return false;
  return aspectRatio < MIN_ELEMENT_ASPECT || aspectRatio > MAX_ELEMENT_ASPECT;
}
