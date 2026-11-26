// Which element or sidebar row the pointer is really attending to
// (SPEC_ELEMENT_STATES.md, С7).
//
// The pointer on its way somewhere crosses a dozen elements and rows. Answering
// every one of them at once turned the interface into a blinking tree. This
// engine turns raw pointer movement into two calmer answers:
//
// - `slow`: the target under a slow or resting pointer, at once. The sidebar
//   lights a row's name from it: the row the click will reach, but not every
//   row a fast sweep crosses.
// - `chosen`: the target the pointer has attended to, after a short dwell at
//   slow speed. The collection links (pills, the lit feed, a row's button)
//   answer this one.
// - `raised`: the element the pointer has arrived on, at once while the lift mode
//   is on, and held while the pointer stays on it at any speed. An element lifts
//   and shows its buttons for this one (С8.6), so a fast sweep across the feed
//   lifts nothing.
// - `isAttending`: the hover preview window's attending mode (С7.11). The
//   window reads it and hears it change through `setAttendingListener`; it is
//   no part of `HoverIntentState`.
//
// The lift reads its speed through a mode with two thresholds: on at or below
// the entry, off above the exit, and once off the pointer must slow to the entry
// again. The preview window has one threshold, `previewSpeed`.
//
// Pure: no React, no DOM. Time and timers come from a clock, so every rule is
// testable to the millisecond.

/**
 * Every number of С7 lives here; change them only together with the spec.
 * The starting values are tuned by the browser acceptance.
 */
export const HOVER_INTENT = {
  /** С7.1: how long a slow pointer rests on a target before it is chosen. */
  dwellMs: 300,
  /**
   * С7.2: the fastest the pointer may move, in px/ms, and still be attending.
   * Deliberate aiming ends well below it; crossing the feed runs at 1 to 3.
   */
  maxSpeed: 0.25,
  /**
   * С7.11: the preview window attends at or below this, in px/ms, and not
   * above it (user's decision of 05.11.2026). A normal hand move to the next
   * row peaks near it; a separate, lower entry left the element on the row before.
   */
  previewSpeed: 0.5,
  /**
   * С8.6, only the feed's elements (user's decision of 05.11.2026): the lift mode
   * turns on at or below `liftEntrySpeed` and off above `liftExitSpeed`, in
   * px/ms. An element is a large target and the lift must answer the moment the
   * hand settles, so these sit far above `maxSpeed`.
   */
  liftEntrySpeed: 3,
  liftExitSpeed: 3.5,
  /** С7.2: the stretch of recent movement the speed is measured over. */
  velocityWindowMs: 60,
  /**
   * С7.3, С7.4: after the pointer leaves the chosen target, neighbours answer
   * a slow pointer at once for this long, and a pointer moving fast over other
   * targets keeps the old answer for this long instead of blinking through
   * every target it crosses. 800 ms read as the answer sticking.
   */
  warmMs: 400,
  /**
   * С7.4: a pointer that leaves the feed or the sidebar, or slows down or
   * stops over empty space, clears the answer after this. It still bridges a
   * gap between two elements crossed at attending speed.
   */
  leaveGraceMs: 150,
  /** С7.5: quiet after the last scroll or reflow step. */
  scrollSettleMs: 150,
  /**
   * С7.6: answers fade in over `fadeInMs` and out over the shorter
   * `fadeOutMs`, so leaving reads as a response, not a lag. They are
   * Отклик's times: CSS holds them as `--motion-enter` and `--motion-exit`,
   * motion.ts as `MOTION_ENTER_MS` and `MOTION_EXIT_MS`; a test keeps them
   * equal (SPEC_MOTION_LEVELS.md, РД8). The graph reads them as they are,
   * at every level (УД9).
   */
  fadeInMs: 150,
  fadeOutMs: 100,
} as const;

export type HoverIntentTiming = typeof HOVER_INTENT;

export interface HoverIntentState {
  slow: string | null;
  chosen: string | null;
  raised: string | null;
}

export interface HoverIntentClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const browserClock: HoverIntentClock = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
};

interface Sample {
  x: number;
  y: number;
  t: number;
  /** Distance from the previous sample; infinite for the first one after entering. */
  step: number;
  /** Speed of that one step, px/ms. */
  stepSpeed: number;
}

/**
 * Pointer events come about once a frame while the pointer moves. A step after
 * a pause is timed as one frame, not as the whole pause: the pointer was still,
 * then moved that far in a frame.
 */
const FRAME_MS = 16;
const MIN_STEP_MS = 4;

/** A mode with two thresholds: on at or below `entry`, off above `exit`. */
function nextMode(on: boolean, speed: number, entry: number, exit: number): boolean {
  return speed <= (on ? exit : entry);
}

export class HoverIntent {
  private readonly clock: HoverIntentClock;
  private readonly timing: HoverIntentTiming;
  private readonly onChange: (state: HoverIntentState) => void;

  private samples: Sample[] = [];
  private lastPoint: { x: number; y: number } | null = null;
  private under: string | null = null;
  private inside = false;
  private leftAt = 0;
  /** Content moved under a still pointer: nothing answers until it moves. */
  private needsMove = false;
  private quietUntil = -Infinity;
  private suspended = false;

  private candidate: { target: string; since: number } | null = null;
  private chosen: string | null = null;
  /** +Infinity while the pointer is on the chosen target. */
  private warmUntil = -Infinity;
  /** Since when a slow or resting pointer has been over no target. */
  private idleSince: number | null = null;
  private slow: string | null = null;
  private lastEmittedChosen: string | null = null;
  private raised: string | null = null;
  /** С8.6: another element takes the lift only in this mode. */
  private liftMode = false;
  /** С7.11: what the preview window last told its listener. */
  private previewAttending = false;
  private attendingListener: (() => void) | null = null;

  private timer: unknown = null;

  constructor(
    onChange: (state: HoverIntentState) => void,
    clock: HoverIntentClock = browserClock,
    timing: HoverIntentTiming = HOVER_INTENT,
  ) {
    this.onChange = onChange;
    this.clock = clock;
    this.timing = timing;
  }

  get state(): HoverIntentState {
    return { slow: this.slow, chosen: this.chosen, raised: this.raised };
  }

  /** Whether the pointer is slow enough to be attending right now. */
  isSlow(): boolean {
    return this.speed(this.clock.now()) <= this.timing.maxSpeed;
  }

  /**
   * С7.11: whether the preview window attends to the pointer right now: the
   * mode is on and the surface answers at all.
   */
  isAttending(): boolean {
    const now = this.clock.now();
    return this.answers(now) && this.speed(now) <= this.timing.previewSpeed;
  }

  /** С7.11: hears `isAttending` change, without new pointer movement too. */
  setAttendingListener(listener: (() => void) | null): void {
    this.attendingListener = listener;
  }

  /**
   * The pointer is over the surface at (x, y), above `target` or a gap
   * (`null`). A report at the same point is not movement: WebKit repeats the
   * last point when content slides under a still pointer, and when a menu goes
   * away from over it, after a `leave` as well (С7.8).
   */
  move(target: string | null, x: number, y: number): void {
    const now = this.clock.now();
    const last = this.lastPoint;
    if (last === null || last.x !== x || last.y !== y) {
      // The first point after entering says nothing about speed: until the
      // window has passed, the pointer may be sweeping straight through.
      const step = last && this.inside ? Math.hypot(x - last.x, y - last.y) : Infinity;
      const previous = this.samples[this.samples.length - 1];
      const elapsed = previous ? Math.min(Math.max(now - previous.t, MIN_STEP_MS), FRAME_MS) : FRAME_MS;
      this.samples.push({ x, y, t: now, step, stepSpeed: step / elapsed });
      this.lastPoint = { x, y };
      // Entering the surface or moving across it is the pointer's own doing.
      this.needsMove = false;
    }
    this.under = target;
    this.inside = true;
    this.evaluate(now);
  }

  /** The pointer left the surface. */
  leave(): void {
    const now = this.clock.now();
    this.inside = false;
    this.under = null;
    this.leftAt = now;
    this.samples = [];
    this.evaluate(now);
  }

  /**
   * Content moved under the pointer: a scroll step or a reflow. The current
   * answer fades once, nothing new answers until the content settles and the
   * pointer really moves (С7.5).
   */
  displace(): void {
    const now = this.clock.now();
    this.quietUntil = now + this.timing.scrollSettleMs;
    this.needsMove = true;
    this.candidate = null;
    this.chosen = null;
    this.warmUntil = -Infinity;
    this.evaluate(now);
  }

  /**
   * A drag or an open menu: nothing answers meanwhile, and the current
   * answer clears at once (С7.8).
   */
  setSuspended(suspended: boolean): void {
    if (this.suspended === suspended) return;
    this.suspended = suspended;
    const now = this.clock.now();
    if (suspended) {
      this.candidate = null;
      this.chosen = null;
      this.warmUntil = -Infinity;
    }
    this.evaluate(now);
  }

  dispose(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * Pointer speed in px/ms: the distance covered over the velocity window, or
   * the latest step's own speed when that is higher, so a sweep that starts
   * after a pause reads as fast from its first step. A resting pointer reads 0
   * once its last step ages out of the window.
   */
  private speed(now: number): number {
    let distance = 0;
    let fastestStep = 0;
    for (let index = this.samples.length - 1; index >= 0; index -= 1) {
      const sample = this.samples[index]!;
      if (this.agedOut(sample, now)) break;
      distance += sample.step;
      fastestStep = Math.max(fastestStep, sample.stepSpeed);
    }
    return Math.max(distance / this.timing.velocityWindowMs, fastestStep);
  }

  /**
   * One sum for the speed, the trim and the timer. The clock's times carry
   * rounding noise, and `now - window` can read a sample as fresh at the very
   * moment `t + window` says it is due: the timer found no moment left, and the
   * element stayed down under a resting pointer.
   */
  private agedOut(sample: Sample, now: number): boolean {
    return sample.t + this.timing.velocityWindowMs <= now;
  }

  private answers(now: number): boolean {
    return this.inside && !this.suspended && !this.needsMove && now >= this.quietUntil;
  }

  private evaluate(now: number): void {
    const { dwellMs, maxSpeed, previewSpeed, liftEntrySpeed, liftExitSpeed } = this.timing;
    // Keep only what the speed can still read.
    while (this.samples.length > 1 && this.agedOut(this.samples[1]!, now)) this.samples.shift();

    const speed = this.speed(now);
    this.liftMode = nextMode(this.liftMode, speed, liftEntrySpeed, liftExitSpeed);
    const attending = this.answers(now);
    const slow = attending && this.under !== null && speed <= maxSpeed ? this.under : null;

    // С8.6: an element stays raised while the pointer is on it, however fast it
    // moves there; another element takes the lift only in the lift mode.
    const keepsRaised = attending && this.raised !== null && this.under === this.raised;
    const raised = keepsRaised
      ? this.raised
      : attending && this.under !== null && this.liftMode ? this.under : null;

    if (slow === null) {
      this.candidate = null;
    } else if (this.candidate?.target !== slow) {
      this.candidate = { target: slow, since: now };
    }

    // A slow or resting pointer over empty space is attending to nothing.
    const idle = attending && this.under === null && speed <= maxSpeed;
    if (!idle) this.idleSince = null;
    else if (this.idleSince === null) this.idleSince = now;

    // The pointer is on the chosen target, or has just left it.
    if (this.chosen !== null) {
      if (this.under === this.chosen && this.inside) {
        this.warmUntil = Infinity;
      } else if (this.warmUntil === Infinity) {
        this.warmUntil = now + this.timing.warmMs;
      }
    }

    const warm = now < this.warmUntil;
    if (this.candidate && (warm || now - this.candidate.since >= dwellMs)) {
      this.chosen = this.candidate.target;
      this.warmUntil = Infinity;
    } else if (this.chosen !== null && this.under !== this.chosen && now >= this.releaseAt()) {
      this.chosen = null;
    }

    if (slow !== this.slow || this.chosen !== this.lastEmittedChosen || raised !== this.raised) {
      this.slow = slow;
      this.raised = raised;
      this.lastEmittedChosen = this.chosen;
      this.onChange({ slow: this.slow, chosen: this.chosen, raised: this.raised });
    }
    const previewAttending = attending && speed <= previewSpeed;
    if (previewAttending !== this.previewAttending) {
      this.previewAttending = previewAttending;
      this.attendingListener?.();
    }
    this.schedule(now, speed);
  }

  /**
   * When the answer for a target the pointer has left clears: after the
   * leave grace once the pointer has left the surface or idles over empty
   * space (С7.4), otherwise at the end of the warm window, while it keeps
   * moving fast.
   */
  private releaseAt(): number {
    const { leaveGraceMs } = this.timing;
    if (!this.inside) return this.leftAt + leaveGraceMs;
    if (this.idleSince !== null) return Math.min(this.idleSince + leaveGraceMs, this.warmUntil);
    return this.warmUntil;
  }

  /** One timer: the next moment an answer could change without new input. */
  private schedule(now: number, speed: number): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
    const { dwellMs, velocityWindowMs } = this.timing;
    const moments: number[] = [];
    // Speed decays as samples age out: a resting pointer becomes slow. The
    // reading changes each time the oldest sample in the window ages out, so
    // a pointer settling on an element lifts it the moment it is slow enough.
    if (speed > 0) {
      const oldest = this.samples.find((sample) => !this.agedOut(sample, now));
      if (oldest) moments.push(oldest.t + velocityWindowMs);
    }
    if (this.candidate && this.chosen !== this.candidate.target) {
      moments.push(this.candidate.since + dwellMs);
    }
    if (this.chosen !== null && this.under !== this.chosen) {
      moments.push(this.releaseAt());
    }
    if (now < this.quietUntil) moments.push(this.quietUntil);
    const next = Math.min(...moments.filter((moment) => moment > now && Number.isFinite(moment)));
    if (!Number.isFinite(next)) return;
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      this.evaluate(this.clock.now());
    }, next - now);
  }
}
