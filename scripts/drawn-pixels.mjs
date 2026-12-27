// What of a node a person sees on the screen: a node's box says where it would
// stand, not whether it is drawn, under what it lies or how faint it is. The
// page is shot with the node and without it, and what changes in the node's box
// is what it draws there (test:drag-actions, test:outside-window).
import { PNG } from "pngjs";

/** The share of `selector`'s box, clipped to the page, that its own drawing
 *  spans, by the narrower of its sides: 1 when it is seen from edge to edge, 0
 *  when nothing of it is. */
export async function drawnShare(page, selector) {
  const box = await page.evaluate((selector) => {
    const { left, top, right, bottom } = document.querySelector(selector).getBoundingClientRect();
    return {
      left: Math.max(0, Math.ceil(left)), top: Math.max(0, Math.ceil(top)),
      right: Math.min(window.innerWidth, Math.floor(right)), bottom: Math.min(window.innerHeight, Math.floor(bottom)),
    };
  }, selector);
  const shot = async () => PNG.sync.read(await page.screenshot({ omitBackground: true }));
  const setVisibility = (value) => page.evaluate(([selector, value]) => {
    document.querySelector(selector).style.visibility = value;
  }, [selector, value]);
  const shown = await shot();
  await setVisibility("hidden");
  const without = await shot();
  await setVisibility("");
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let y = box.top; y < box.bottom; y += 1) {
    for (let x = box.left; x < box.right; x += 1) {
      const at = (y * shown.width + x) * 4;
      if (shown.data.compare(without.data, at, at + 4, at, at + 4) === 0) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
    }
  }
  if (right < left) return 0;
  return Math.min((right - left) / (box.right - box.left), (bottom - top) / (box.bottom - box.top));
}

/** A corner of an element, which shows what lies behind it. */
const CORNER_PX = 10;
/** Shades nobody tells apart, of 255. */
const SAME_SHADE = 8;

/** How many pixels of two shots of one element, `one` and `other`, differ in
 *  colour, its corners left out. */
export function differingPixels(one, other) {
  const [a, b] = [PNG.sync.read(one), PNG.sync.read(other)];
  if (a.width !== b.width || a.height !== b.height) return a.width * a.height;
  let count = 0;
  for (let y = 0; y < a.height; y += 1) {
    for (let x = 0; x < a.width; x += 1) {
      if (Math.min(x, a.width - 1 - x) < CORNER_PX && Math.min(y, a.height - 1 - y) < CORNER_PX) continue;
      const at = (y * a.width + x) * 4;
      if ([0, 1, 2].some((part) => Math.abs(a.data[at + part] - b.data[at + part]) > SAME_SHADE)) count += 1;
    }
  }
  return count;
}
