// What a person sees of a dragged element frame by frame, on the page and in
// the outside window alike (SPEC_DRAG_ACTIONS.md, ДП8 to ДП10): the element's
// pose against the pointer and its caption. test:drag-actions and
// test:outside-window read their frames with this one reader and hold them to
// the same bounds.

/** Installs `window.__auditDrag`, what is seen now, and the recording of every
 *  frame, `window.__auditRecord` and `window.__auditFrames`. Runs in the page. */
export function installDragReader() {
  let pointer = { x: 0, y: 0 };
  window.addEventListener("pointermove", (event) => {
    pointer = { x: event.clientX, y: event.clientY };
  }, true);
  const boxOf = (node) => {
    const { left, top, right, bottom, width, height } = node.getBoundingClientRect();
    return { left, top, right, bottom, width, height };
  };
  const opacityOf = (node) => (getComputedStyle(node).visibility === "hidden" ? 0 : Number(getComputedStyle(node).opacity));
  window.__auditDrag = () => {
    const element = document.querySelector("[data-feed-drag-stack-front] [data-element-preview]")
      ?? document.querySelector("[data-drag-view] [data-element-preview]");
    // Any caption a person could make out, coming, standing or going.
    const plates = [...document.querySelectorAll("[data-drag-caption]")].filter((node) => opacityOf(node) > 0);
    const [plate] = plates;
    const words = plate === undefined ? [] : [...plate.querySelectorAll("[data-drag-caption-words]")];
    const row = document.elementsFromPoint(pointer.x, pointer.y)
      .map((node) => node.closest("[data-sidebar-row-key]")).find((node) => node !== null);
    const said = plate === undefined ? undefined : (words.length === 0 ? plate : words.find((node) => node.hasAttribute("data-named")));
    return {
      time: performance.now(),
      pointer,
      // What goes with the pointer whatever the pose, as this frame draws it.
      carried: element && boxOf(element.closest("[data-drag-view]")),
      element: element && {
        ...boxOf(element),
        scale: element.getBoundingClientRect().width / parseFloat(getComputedStyle(element).width),
        // The share of the feed's lift it still has: its buttons'.
        raised: Number(getComputedStyle(element.querySelector("[data-element-hover-more-action]") ?? document.createElement("i")).opacity || 0),
      },
      captions: plates.length,
      caption: plate === undefined ? null : {
        ...boxOf(plate),
        shown: plate.hasAttribute("data-shown"),
        text: said?.textContent ?? "",
        color: said && getComputedStyle(said).color,
        opacity: opacityOf(plate),
        place: plate.closest("[data-drag-caption-place]").dataset.dragCaptionPlace,
        words: (words.length === 0 ? [plate] : words)
          .map((node) => ({ text: node.textContent, right: node.getBoundingClientRect().right, opacity: node === plate ? 1 : opacityOf(node) }))
          .filter(({ opacity }) => opacity > 0),
      },
      row: row?.getAttribute("data-sidebar-row-key") ?? null,
      page: { width: window.innerWidth, height: window.innerHeight },
    };
  };
  let recording = null;
  window.__auditRecord = () => {
    const frames = [];
    recording = frames;
    const frame = () => {
      if (recording !== frames) return;
      frames.push(window.__auditDrag());
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  };
  window.__auditFrames = () => {
    const frames = recording ?? [];
    recording = null;
    return frames;
  };
}

/** The product's spring (src/lib/spring.ts): critically damped, response
 *  0.3 s. Its share of a path from rest `ms` in, and the most of the path it
 *  ever goes a second, ω / e. */
const OMEGA = (2 * Math.PI) / 0.3;
const springShare = (ms) => 1 - (1 + (OMEGA * ms) / 1000) * Math.exp((-OMEGA * ms) / 1000);
const SPRING_TOP_SPEED = OMEGA / Math.E;
/** How much longer than its own clock says a frame may have been. */
const FRAME_SLACK_MS = 9;
/** The most of its path a move from rest goes in one frame of 60 a second. */
const FIRST_FRAME_SHARE = 0.1;
/** Letters this faint are not made out. */
const UNSEEN = 0.02;

/** A pose's parts: the size, and where the element's corner stands from what
 *  goes with the pointer, with what is no change of each. */
const PARTS = [
  { name: "size", still: 0.0005, of: ({ element }) => element.scale },
  { name: "place across", still: 0.5, of: ({ element, carried }) => element.left - carried.left },
  { name: "place down", still: 0.5, of: ({ element, carried }) => element.top - carried.top },
];

/** What of a run of frames is a jump: a part of the pose that goes faster than
 *  the spring can, or that spends more than a tenth of its path on its first
 *  frame from rest. A move from rest is held to its own path; one turned on its
 *  way, to `spans`, the longest path of each part. */
export function poseJumps(frames, spans = null) {
  const jumps = [];
  const drawn = frames.filter(({ element }) => element !== null);
  for (const [index, { name, still, of }] of PARTS.entries()) {
    const values = drawn.map(of);
    const span = spans === null ? Math.max(...values) - Math.min(...values) : Math.abs(spans[index]);
    let moving = spans !== null;
    for (let at = 1; at < drawn.length; at += 1) {
      const step = Math.abs(values[at] - values[at - 1]);
      if (step <= still) continue;
      const ms = drawn[at].time - drawn[at - 1].time;
      const most = moving
        ? SPRING_TOP_SPEED * span * ((ms + FRAME_SLACK_MS) / 1000)
        : Math.max(FIRST_FRAME_SHARE, springShare(ms + FRAME_SLACK_MS)) * span;
      if (step > most + still) jumps.push(`${name}: ${step.toFixed(3)} in ${ms.toFixed(0)} ms, ${moving ? "at most" : "from rest at most"} ${most.toFixed(3)}`);
      moving = true;
    }
  }
  return jumps;
}

/** How far apart the clocks of two reads in one frame may be: WebKit counts a
 *  box in motion by its last style or anew by the time of the read, which goes
 *  by whole milliseconds. On the screen both parts move by one clock. */
const READ_CLOCK_MS = 1;

/** Frames whose caption is off its place under the element: its left edge on
 *  the element's, 4 px under it, but for what the element itself goes in the
 *  clock of a read. At rest that is nothing. */
export function captionsOff(frames, within = 0.75) {
  const pixels = ({ element, carried }) => [element.left - carried.left, element.bottom - carried.top];
  const speed = (one, other) => (!one?.element || !other?.element ? 0
    : Math.max(...pixels(one).map((value, at) => Math.abs(value - pixels(other)[at]))) / (other.time - one.time));
  return frames.filter((frame, at) => {
    const { element, caption } = frame;
    if (element === null || caption === null) return false;
    const read = READ_CLOCK_MS * Math.max(speed(frames[at - 1], frame), speed(frame, frames[at + 1]));
    return Math.abs(caption.left - element.left) > within + read || Math.abs(caption.top - element.bottom - 4) > within + read;
  });
}

/** Frames whose caption is not one whole plate with words a person can read:
 *  two plates, words past its edge, no words. */
export function captionsBroken(frames) {
  return frames.filter(({ captions, caption }) => captions > 1 || (caption !== null && (
    caption.words.some(({ right, opacity }) => opacity > UNSEEN && right > caption.right + 0.5)
    || Math.max(0, ...caption.words.map(({ opacity }) => opacity)) < 0.2)));
}

/** How many frames show the plate, or a word on it, between unseen and whole. */
export const between = (values) => values.filter((value) => value > UNSEEN && value < 1 - UNSEEN).length;

/** A run of frames as the report shows it: ms, size, corner from the pointer. */
export function poseTrack(frames) {
  const drawn = frames.filter(({ element }) => element !== null);
  return drawn.map((frame) => `${(frame.time - drawn[0].time).toFixed(0)}: ${PARTS.map(({ of }) => of(frame).toFixed(3)).join(" ")}`).join(" | ");
}
