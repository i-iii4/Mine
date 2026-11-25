// A tab's label: one line that dissolves at its right edge when it does not
// fit, instead of ending in an ellipsis (DESIGN_SYSTEM.md, «Растворение
// кромок»; user's decision of 11.10.2026: the tabs dissolve, the path, the
// clipper's header, menus, search results and lists keep their ellipsis).
//
// Whether the text fits is measured, since the dissolve must not eat the end
// of a label that does. The mask itself is global.css's `[data-fade-text]`
// rule, on this element alone: a hover plate, a chevron or a button beside
// the text stays whole.

import {
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type RefObject,
} from "react";
import { cn } from "@/lib/utils";

/** How far the element's text runs: within its box less `room`
 *  (`"fits"`), past that but within the box (`"room"`), or past the box
 *  (`"overflow"`). `room` is what a control beside the text may take from its
 *  end (a tab's close button). Measured on every change of the text and
 *  every resize of the element: a window, sidebar or tab narrowing the label
 *  measures it again. Past the box is `scrollWidth`; into the room is the
 *  width of the text itself, a range over it, since `scrollWidth` is never
 *  less than the box. */
export function useTextOverflow(
  ref: RefObject<HTMLElement | null>,
  text: string,
  room = 0,
): "fits" | "room" | "overflow" {
  const [reach, setReach] = useState<"fits" | "room" | "overflow">("fits");
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      if (node.scrollWidth > node.clientWidth) {
        setReach("overflow");
        return;
      }
      if (room <= 0) {
        setReach("fits");
        return;
      }
      const text = document.createRange();
      text.selectNodeContents(node);
      // No text, or no box laid out yet, reaches no room.
      const reachesRoom = text.getBoundingClientRect().width > Math.max(0, node.getBoundingClientRect().width - room);
      setReach(reachesRoom ? "room" : "fits");
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref, text, room]);
  return reach;
}

interface FadeTextProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  text: string;
  /** Room in px a control beside the text takes from its end when shown,
   *  by `--fade-text-room` (a tab's close button on hover). A text that
   *  fits its box but runs into that room is marked `data-overflow="room"`,
   *  so the strip dissolves it there instead of cutting it (В46). */
  room?: number;
}

/** One line of `text` as a flex item that may shrink: it clips what does not
 *  fit and dissolves it over the last 24px.
 *
 *  Both the clip (`overflow: hidden`) and the mask stop at the element's own
 *  box, across and down alike. A label of one line set tight (`leading-none`,
 *  its box one em tall) would cut every glyph taller than its line: an
 *  emoji of Apple Color Emoji stands 1em above its baseline and 0.25em below,
 *  1.25em in all, and lost its top and bottom (16.11.2026; WebKit, SF Mono,
 *  the baseline 0.877em down the box: 0.125em cut on each side; the
 *  descender of «g» and the breve of «Й» too). The box holds a quarter em
 *  more above and below, which keeps a 1.25em glyph
 *  whole wherever the font puts the baseline in the lower quarter of the
 *  line; the negative margin takes the same room back, so the label stands
 *  where it stood and is as tall to its row. */
export function FadeText({ text, room = 0, className, ...props }: FadeTextProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const reach = useTextOverflow(ref, text, room);
  return (
    <span
      ref={ref}
      data-fade-text=""
      data-overflow={reach === "overflow" ? "true" : reach === "room" ? "room" : undefined}
      className={cn("min-w-0 overflow-hidden whitespace-nowrap py-[0.25em] -my-[0.25em]", className)}
      {...props}
    >
      {text}
    </span>
  );
}
