import { createContext } from "react";
import type { LightElement } from "@/types";

/// Why an element's media slot has no picture to paint. Only consulted when the
/// element has no preview it can show: no derived preview in the row, or one
/// whose file did not load.
///
/// - `pending`: the preview is on the way. The slot is a quiet fill with no
///   words, so the element reads as loading rather than broken.
/// - `missing`: no preview, and none is on the way. The image element names
///   itself and the file to look for on disk (SPEC_VAULT_LIFECYCLE.md, П23).
/// - `unreadable`: the preview file is on disk but gives up no pixels
///   (SPEC_ELEMENT_MEDIA_GEOMETRY.md).
///
/// Contract: SPEC_ELEMENT_MEDIA_GEOMETRY.md, «Элемент без превью».
export type ElementPreviewState = "pending" | "missing" | "unreadable";

/// Whether the background pass that builds previews for the open space is
/// still running. The app shell provides it.
///
/// The row itself cannot tell a preview that is not built yet from a source
/// that is gone: both arrive with no manifest and no flag, because the index
/// collapses `preview_error_kind` to `content_in_cloud` and
/// `preview_unreadable` only, and `missing_source` never reaches the element.
/// While the pass runs, an element without a preview is therefore taken as
/// waiting for it. The default `false` means no pass is known to be running:
/// an element without a preview then keeps naming its file, so a file that is
/// really gone is never disguised as loading.
export const PreviewsPendingContext = createContext(false);

/// The state of an element that has no preview to paint.
///
/// A broken preview file is a fact recorded by the index and wins. Content
/// held by iCloud is a file that exists and is waiting, so it is pending
/// whatever the pass is doing (SPEC_CLOUD_STORAGE.md, Х6). Everything else
/// is pending exactly while the preview pass runs.
export function elementPreviewState(
  element: Pick<LightElement, "content_in_cloud" | "preview_unreadable">,
  previewsPending: boolean,
): ElementPreviewState {
  if (element.preview_unreadable) return "unreadable";
  if (element.content_in_cloud || previewsPending) return "pending";
  return "missing";
}
