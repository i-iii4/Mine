import type { ContextMenuData, PageMetadata } from "./messaging";
import { xPostAddress, xPostName } from "./socialContent";

function durableImageSourceUrl(srcUrl: string | undefined): string {
  const value = srcUrl?.trim() ?? "";
  return /^https?:\/\//i.test(value) ? value : "";
}

/**
 * What "Save link" on page A captures for link B: the address of B and
 * nothing read from A. B is not loaded anywhere, so it has no title, cover,
 * description or author here; A's are never attached to it
 * (SPEC_AUDIT_FIXES.md, Ф5, Ф6, В4.2). B is also the capture's document. The
 * tab, which shows A, is not read for B's content: Content says why instead
 * (SPEC_DEEP_AUDIT.md, Е3.17). A screenshot or crop takes the page the tab
 * shows and goes with the element of B, as for any clip (SPEC_CLIPPER.md, Р9,
 * 12.10.2026).
 */
export function linkTargetMetadata(linkUrl: string): PageMetadata {
  return {
    documentUrl: linkUrl,
    url: linkUrl,
    title: "",
    description: "",
    image: null,
    author: null,
    ogType: null,
    favicon: null,
    selection: "",
    detectedType: "link",
    isArticle: false,
  };
}

export function applySaveImageContextMenu(
  ctx: Pick<ContextMenuData, "srcUrl">,
  meta: PageMetadata,
): void {
  const imageUrl = ctx.srcUrl?.trim() || undefined;

  meta.detectedType = "image";
  meta.imageToSave = imageUrl;
  meta.url = durableImageSourceUrl(imageUrl);
}

/**
 * A picture whose element links to an X post is that post's (SPEC_CLIPPER.md,
 * «Имя картинки из поста X», 30.11.2026): it is named as the post is, by the
 * text `readPostName` reads of the post in the page, and its author is the
 * post's, so the name, `url` and `author` speak of one post. A post the page
 * does not show is named `@handle`. A picture whose `meta.url` is no X post
 * keeps the page's name and author.
 */
export async function applyXPostToPicture(
  meta: PageMetadata,
  readPostName: (postUrl: string) => Promise<string | null>,
): Promise<void> {
  const post = xPostAddress(meta.url);
  if (!post) return;
  meta.author = `@${post.handle}`;
  meta.title = (await readPostName(meta.url).catch(() => null)) ?? xPostName("", post.handle);
}
