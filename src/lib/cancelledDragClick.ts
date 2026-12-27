// The click a drag's release makes is no click of a person
// (SPEC_DRAG_ACTIONS.md, ДП5).

let stop: (() => void) | null = null;

/** A press whose release is still to come is a press of its own again. */
export function takeReleaseClick(): void {
  stop?.();
}

/**
 * A drag was cancelled with the button still down. Its release makes a click
 * where the press began, and the drag library stops hearing clicks 50 ms after
 * the cancel: Escape and a release over the element would open it. The click of
 * that release does nothing (SPEC_DRAG_ACTIONS.md, ДП5); one of any later
 * press works.
 */
export function ignoreReleaseClick(): void {
  const { signal, done } = ignoreClick();
  window.addEventListener("pointerup", () => doneAfterClick(signal, done), { capture: true, signal });
}

/**
 * A drag was let go: its release has passed, its click is next. The drag
 * library keeps that click from the page, but not from the browser, which would
 * follow a link under it and load the page again.
 */
export function ignoreDropClick(): void {
  const { signal, done } = ignoreClick();
  doneAfterClick(signal, done);
}

/** The next click does nothing, unless a press comes first. */
function ignoreClick(): { signal: AbortSignal; done: () => void } {
  stop?.();
  const listeners = new AbortController();
  const { signal } = listeners;
  const done = () => {
    listeners.abort();
    stop = null;
  };
  stop = done;
  window.addEventListener("click", (event) => {
    event.stopPropagation();
    event.preventDefault();
    done();
  }, { capture: true, signal });
  window.addEventListener("pointerdown", done, { capture: true, signal });
  return { signal, done };
}

/** The click comes right after its release, in the same turn. */
function doneAfterClick(signal: AbortSignal, done: () => void): void {
  setTimeout(() => {
    if (!signal.aborted) done();
  }, 0);
}
