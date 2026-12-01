/**
 * The inline styles of a renderer's markup under the app's style policy
 * (ARCHITECTURE.md, 078, rule 4). KaTeX places every part of a formula by
 * `style` attributes, Pele ties a diagram's colours to the theme by them.
 * The policy carries a nonce, and with a nonce the browser refuses every
 * `style` attribute its HTML parser meets: the attribute stays in the
 * markup, its rules do not apply, and the page reports a refusal.
 *
 * So no `style` attribute reaches the parser. `withoutStyleAttributes`
 * renames each one in the markup's text before it is put in the page, and
 * `applyMarkupStyles` sets the styles through `element.style`, which the
 * policy does not check.
 */

/** Where the inline styles of a renderer's markup wait until they are set. */
export const MARKUP_STYLE_ATTRIBUTE = "data-markup-style";

const SPACE = /\s/;
const NAME_END = /[\s=>/]/;
const TAG_START = /[A-Za-z]/;

/** `html` with every `style` attribute of its tags named
 *  `data-markup-style`, its value untouched. Only an attribute's name inside
 *  a start tag is renamed: the word in a text, in a comment or in another
 *  attribute's value stays as written. */
export function withoutStyleAttributes(html: string): string {
  if (!/style/i.test(html)) return html;
  let out = "";
  let copied = 0;
  let at = 0;
  const length = html.length;
  while (at < length) {
    const open = html.indexOf("<", at);
    if (open === -1) break;
    if (html.startsWith("<!--", open)) {
      const close = html.indexOf("-->", open + 4);
      at = close === -1 ? length : close + 3;
      continue;
    }
    if (!TAG_START.test(html[open + 1] ?? "")) {
      // An end tag, a declaration or a lone `<` of a text.
      at = open + 1;
      continue;
    }
    at = open + 1;
    while (at < length && !NAME_END.test(html[at]!)) at += 1;
    // The attributes of the start tag, up to its `>`.
    while (at < length) {
      while (at < length && (SPACE.test(html[at]!) || html[at] === "/")) at += 1;
      if (at >= length || html[at] === ">") break;
      const nameStart = at;
      // A name may begin with `=` (the HTML parser reads it so).
      at += 1;
      while (at < length && !NAME_END.test(html[at]!)) at += 1;
      if (html.slice(nameStart, at).toLowerCase() === "style") {
        out += html.slice(copied, nameStart) + MARKUP_STYLE_ATTRIBUTE;
        copied = at;
      }
      while (at < length && SPACE.test(html[at]!)) at += 1;
      if (html[at] !== "=") continue;
      at += 1;
      while (at < length && SPACE.test(html[at]!)) at += 1;
      const quote = html[at];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, at + 1);
        at = close === -1 ? length : close + 1;
      } else {
        while (at < length && !SPACE.test(html[at]!) && html[at] !== ">") at += 1;
      }
    }
    at += 1;
  }
  return out + html.slice(copied);
}

/** Sets the inline styles of the markup under `root` through the CSSOM and
 *  takes the waiting attribute away: the nodes then hold their styles as
 *  nodes of the renderer's own markup would. */
export function applyMarkupStyles(root: Element): void {
  for (const node of root.querySelectorAll<HTMLElement | SVGElement>(`[${MARKUP_STYLE_ATTRIBUTE}]`)) {
    node.style.cssText = node.getAttribute(MARKUP_STYLE_ATTRIBUTE) ?? "";
    node.removeAttribute(MARKUP_STYLE_ATTRIBUTE);
  }
}
