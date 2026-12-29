// What a person sees of a dragged element frame by frame, on the page and in
// the outside window alike (SPEC_DRAG_ACTIONS.md, ДП8 to ДП10, ДП22 to ДП24):
// the element's pose against the pointer, its caption, and how it goes once it
// is let go. test:drag-actions and
// test:outside-window read their frames with this one reader and hold them to
// the same bounds.

/** Installs `window.__auditDrag`, what is seen now, and the recording of every
 *  frame, `window.__auditRecord` and `window.__auditFrames`. Runs in the page. */
export function installDragReader() {
  let pointer = { x: 0, y: 0 };
  window.addEventListener("pointermove", (event) => {
    pointer = { x: event.clientX, y: event.clientY };
  }, true);
  // When what is dragged was let go: by the button on the page, by the audit's
  // word in the outside window, which hears no pointer.
  let released = null;
  window.__auditRelease = () => {
    released = performance.now();
  };
  window.addEventListener("pointerup", window.__auditRelease, true);
  window.addEventListener("pointerdown", () => {
    released = null;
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
    const lit = document.querySelector("[data-sidebar-search-drop-over]") !== null ? "field"
      : document.querySelector('[data-sidebar-row-focus-mode="true"] [data-sidebar-row-focused="true"]')?.getAttribute("data-sidebar-row-key") ?? null;
    return {
      time: performance.now(),
      pointer,
      released,
      // The target that answers the drag, and how many dragged things are seen.
      lit,
      views: [...document.querySelectorAll("[data-drag-view-element]")].filter((node) => opacityOf(node) > 0.02).length,
      // What goes with the pointer whatever the pose, as this frame draws it.
      carried: element && boxOf(element.closest("[data-drag-view]")),
      element: element && {
        ...boxOf(element),
        scale: element.getBoundingClientRect().width / parseFloat(getComputedStyle(element).width),
        opacity: opacityOf(element.closest("[data-drag-view-element]")),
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

/** The product's springs (src/lib/spring.ts), critically damped: the hand's
 *  answer, response 0.3 s, and what was let go, 0.25 s. The share of a path from
 *  rest `ms` in, and the most of the path a spring ever goes a second, ω / e. */
const HAND_RESPONSE_S = 0.3;
const LET_GO_RESPONSE_S = 0.25;
const omegaOf = (responseS) => (2 * Math.PI) / responseS;
const springShare = (ms, omega) => 1 - (1 + (omega * ms) / 1000) * Math.exp((-omega * ms) / 1000);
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
 *  way, to `spans`, the longest path of each part. `carriedOn` it keeps the
 *  speed it had, up to the most that does not take it past its end, ω. */
export function poseJumps(frames, spans = null, { responseS = HAND_RESPONSE_S, carriedOn = false } = {}) {
  const omega = omegaOf(responseS);
  const top = carriedOn ? omega : omega / Math.E;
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
        ? top * span * ((ms + FRAME_SLACK_MS) / 1000)
        : Math.max(FIRST_FRAME_SHARE, springShare(ms + FRAME_SLACK_MS, omega)) * span;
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

/** The share of its way a dropped element has gone when it begins to fade, and
 *  when nothing of it is left, ms (ДП22): 155 and 100, and a few frames. */
const FADES_AT_SHARE = 0.9;
const GONE_MS = 300;
/** What of its way it may have still to go in the last frame a person makes it
 *  out, 180 ms in: 6 %, and the clock of a read. */
const LEFT_AT_END = 0.08;

/** A box's parts with what is no change of each. */
const BOX_PARTS = [["height", 0.5], ["left", 0.5], ["top", 0.5]];

/**
 * What is wrong with how a dropped element goes (ДП22 to ДП24): into the place
 * `into` on the page, or with none fading where it was let go. The frames begin
 * before the release and go on past its end. `lit` is the target that answers
 * the drag until the element is gone; `turned`, let go on its way to its size.
 */
export function landingFaults(frames, { into = null, level = "full", lit = null, turned = false }) {
  const at = frames.findIndex(({ released }) => released !== null);
  const held = frames[at - 1];
  if (!held?.element) return { faults: ["nothing was held"], track: "" };
  const after = frames.slice(at);
  const shown = after.filter(({ element }) => element !== null && element.opacity > UNSEEN);
  const track = shown.map(({ time, released, element }) => `${(time - released).toFixed(0)}: ${element.height.toFixed(0)} high at ${element.left.toFixed(0)},${element.top.toFixed(0)}, ${element.opacity.toFixed(2)}`).join(" | ");
  const faults = [];
  const dim = lit === null ? [] : shown.filter((frame) => frame.lit !== lit);
  if (dim.length > 0) faults.push(`its target is dim in ${dim.length} of ${shown.length} frames`);
  if (after.some(({ views }) => views > 1)) faults.push("two of it are seen");
  if (after.at(-1).element !== null) faults.push("it is still on the page");
  if (level === "off") {
    if (shown.length > 1) faults.push(`it is seen in ${shown.length} frames`);
    return { faults, track };
  }
  if (shown.length < 5) return { faults: [...faults, `it is seen in ${shown.length} frames after the release`], track };
  const last = shown.at(-1);
  if (last.time - last.released > GONE_MS) faults.push(`it is seen ${(last.time - last.released).toFixed(0)} ms on`);
  const opacities = shown.map(({ element }) => element.opacity);
  if (opacities.some((value, index) => value > (opacities[index - 1] ?? 1) + 0.001)) faults.push("it brightens on its way out");
  if (between(opacities) < 3) faults.push(`its fade has ${between(opacities)} frames`);
  const goes = into !== null && level === "full";
  const start = goes || !turned ? held.element : shown[0].element;
  const goal = { height: start.height, left: start.left, top: start.top };
  if (goes) {
    goal.height = Math.min(start.height, into.height);
    const width = (start.width * goal.height) / start.height;
    const centre = Math.min(Math.max(held.pointer.x, into.x + width / 2), into.x + into.width - width / 2);
    goal.left = Math.min(Math.max(centre - width / 2, 0), held.page.width - width);
    goal.top = into.y + (into.height - goal.height) / 2;
    const spans = [1 - goal.height / start.height, goal.left - start.left, goal.top - start.top];
    faults.push(...poseJumps([held, ...shown], turned ? spans : null, { responseS: LET_GO_RESPONSE_S, carriedOn: turned }));
  }
  const fading = shown.find(({ element }) => element.opacity < 1);
  if (fading === undefined) return { faults: [...faults, "it never fades"], track };
  for (const [part, still] of BOX_PARTS) {
    const values = [start[part], ...shown.map(({ element }) => element[part])];
    const way = goal[part] - start[part];
    const share = (value) => (value - start[part]) * Math.sign(way);
    const strays = values.filter((value, index) => (Math.abs(way) <= still
      ? Math.abs(value - goal[part]) > still + 0.5
      : share(value) > Math.abs(way) + still || share(value) < share(values[index - 1] ?? value) - still));
    if (strays.length > 0) faults.push(`its ${part} goes back or past its end in ${strays.length} frames`);
    if (Math.abs(last.element[part] - goal[part]) > LEFT_AT_END * Math.abs(way) + 1) faults.push(`its ${part} ends at ${last.element[part].toFixed(1)}, not ${goal[part].toFixed(1)}`);
    if (goes && Math.abs(way) > 10 && Math.abs(fading.element[part] - start[part]) < FADES_AT_SHARE * Math.abs(way) - 1) faults.push(`it fades with its ${part} ${((100 * share(fading.element[part])) / Math.abs(way)).toFixed(0)} % of the way`);
  }
  return { faults, track };
}
