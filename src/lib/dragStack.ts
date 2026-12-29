// The stack a group of elements is dragged as (SPEC_DRAG_ACTIONS.md, ДП8): the
// element taken in front, the next ones behind it, each a little off and
// turned. Every element keeps its own height, so one behind may end lower than
// the front one: the caption stands under the lowest.

/** Behind the front element, by the front one's corner and middle, px and
 *  degrees. */
export const DRAG_STACK_LAYERS = [
  { index: 0, x: 0, y: 0, rotate: 0, shadow: "lg" },
  { index: 1, x: -6, y: -6, rotate: -0.9, shadow: "md" },
  { index: 2, x: 7, y: -11, rotate: 0.75, shadow: "sm" },
  { index: 3, x: -2, y: -16, rotate: -0.45, shadow: "sm" },
] as const;

/** Where the element of the stack's `layer`, `height` tall, ends below the top
 *  of the front one, which is `front` wide and tall: turned about the front
 *  one's middle, its lower corner on one side comes down. */
export function dragStackLayerBottom(layer: number, height: number, front: { width: number; height: number }): number {
  const { y, rotate } = DRAG_STACK_LAYERS[layer] ?? DRAG_STACK_LAYERS[0];
  const turn = (rotate * Math.PI) / 180;
  const middle = front.height / 2;
  return middle + y + (height - middle) * Math.cos(turn) + (front.width / 2) * Math.abs(Math.sin(turn));
}

/** Where what is dragged in `view` ends below its top at its own size: an
 *  element by its height, a stack by the lowest of its elements. */
export function dragViewBottom(view: HTMLElement): number {
  const front = { width: view.offsetWidth, height: view.offsetHeight };
  const layers = Array.from(view.querySelectorAll<HTMLElement>("[data-feed-drag-stack-layer]"), (layer) => (
    dragStackLayerBottom(
      Number(layer.dataset.feedDragStackLayerIndex),
      layer.querySelector<HTMLElement>("[data-feed-drag-stack-element]")?.offsetHeight ?? 0,
      front,
    )
  ));
  return Math.max(front.height, ...layers);
}
