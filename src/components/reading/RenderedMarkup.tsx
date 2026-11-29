import { useCallback, useLayoutEffect, useRef, type ComponentPropsWithoutRef } from "react";
import { applyMarkupStyles } from "@/lib/markupStyles";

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
 * styles are given back through the CSSOM before the frame is drawn.
 */
export function RenderedMarkup({ html, inline = false, ...props }: RenderedMarkupProps) {
  const ref = useRef<HTMLElement | null>(null);
  const setRef = useCallback((node: HTMLElement | null) => {
    ref.current = node;
  }, []);
  useLayoutEffect(() => {
    if (ref.current) applyMarkupStyles(ref.current);
  }, [html]);
  return inline
    ? <span ref={setRef} {...props} dangerouslySetInnerHTML={{ __html: html }} />
    : <div ref={setRef} {...props} dangerouslySetInnerHTML={{ __html: html }} />;
}
