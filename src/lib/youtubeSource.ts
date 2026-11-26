import "../../extension/lib/youtubeSource.js";
import type { YoutubeSource } from "../../extension/lib/youtubeSource.types";

export type { YoutubeSource };

/** Interpret only an element's source URL, never links inside its article body. */
export function parseYoutubeSource(url: string | null | undefined): YoutubeSource | null {
  return globalThis.MineYoutubeSource.parse(url);
}
