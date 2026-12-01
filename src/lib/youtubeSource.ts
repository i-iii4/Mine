import "../../extension/lib/youtubeSource.js";
import type { YoutubeSource } from "../../extension/lib/youtubeSource.types";
import type { LightElement } from "@/types";

export type { YoutubeSource };

/** The YouTube video an address names, by the one grammar the core and the
 *  clipper share. Two addresses are read with it: an element's source URL and
 *  the destination of an embed in image syntax, `![](address)`, which is a
 *  video of the text (SPEC_NOTE_BODY_CONTENT.md, МТ11.1). An ordinary link or
 *  a bare address in the text is a link and is never read here. */
export function parseYoutubeSource(url: string | null | undefined): YoutubeSource | null {
  return globalThis.MineYoutubeSource.parse(url);
}

/** Where YouTube serves a video's cover: what a video without a saved cover
 *  shows before it starts (МТ11.5). */
export function youtubeCoverAddress(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

/** A `thumbnail` kept as a web address is no cover file. */
const WEB_ADDRESS = /^https?:\/\//i;

/** The cover of a YouTube video of an element (МТ11.5): the cover file saved
 *  for the video, a path from the space root; else the element's `thumbnail`
 *  file when the video is the one its `url` names; else the cover's address
 *  on YouTube. */
export function youtubeCoverReference(
  element: Pick<LightElement, "url" | "thumbnail" | "video_covers">,
  videoId: string,
): string {
  const saved = element.video_covers?.[videoId];
  if (saved) return saved;
  if (element.thumbnail && !WEB_ADDRESS.test(element.thumbnail) && parseYoutubeSource(element.url)?.videoId === videoId) {
    return element.thumbnail;
  }
  return youtubeCoverAddress(videoId);
}
