import { useCallback, useLayoutEffect, useMemo, useRef, type ComponentPropsWithoutRef } from "react";
import { applyMarkupStyles, withoutStyleAttributes } from "@/lib/markupStyles";

type RenderedMarkupProps = Omit<ComponentPropsWithoutRef<"div">, "children" | "dangerouslySetInnerHTML"> & {
  /** The markup a renderer drew: KaTeX's HTML, Pele's SVG. */
  html: string;
  /** A formula in a line stands in a `span`. */
  inline?: boolean;
};

/**
 * Markup a renderer drew, in the page with its inline styles: KaTeX places
 * every part of a formula by `style` attributes, Pele ties a diagram's
 * colours and font to the theme by them (SPEC_READING_MODE.md, Ч7, Ч9). The
 * page's style policy refuses a `style` attribute of parsed HTML, so the
 * markup enters the page without one, and the styles are set through the
 * CSSOM before the frame is drawn (ARCHITECTURE.md, 078, rule 4).
 */
export function RenderedMarkup({ html, inline = false, ...props }: RenderedMarkupProps) {
  const ref = useRef<HTMLElement | null>(null);
  const setRef = useCallback((node: HTMLElement | null) => {
    ref.current = node;
  }, []);
  const markup = useMemo(() => withoutStyleAttributes(html), [html]);
  useLayoutEffect(() => {
    if (ref.current) applyMarkupStyles(ref.current);
  }, [markup]);
  return inline
    ? <span ref={setRef} {...props} dangerouslySetInnerHTML={{ __html: markup }} />
    : <div ref={setRef} {...props} dangerouslySetInnerHTML={{ __html: markup }} />;
}
