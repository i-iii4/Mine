import { LoaderCircle } from "lucide-react";

/**
 * The loading ring (DESIGN_SYSTEM.md, «Кольцо загрузки»): a wait with no
 * percent, beside the words that name it. lucide's `LoaderCircle` at the 13 px
 * of every icon, its line the 1 px of `svg.lucide`, in the colour of the words,
 * turning at every motion level. The words say the wait, so the ring itself is
 * hidden from a screen reader.
 */
export function Spinner() {
  return <LoaderCircle aria-hidden="true" className="size-[13px] shrink-0 animate-spin" data-spinner="" />;
}
