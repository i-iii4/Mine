let last = 0;
let line: Promise<unknown> = Promise.resolve();

/**
 * Sends this page's next report about dragged elements once the one before it
 * was taken. Calls may reach the backend in any order (SPEC_TABS.md, В10), and
 * it takes no report numbered below one it has: a drag's beginning overtaken by
 * what comes after it would be lost. One line and one count for the page: what
 * it says of its own drag and of another window's over it (SPEC_DRAG_ACTIONS.md,
 * ДП12) are numbered alike.
 */
export function reportElements<T>(send: (seq: number) => Promise<T>): Promise<T> {
  const sent = line.then(() => {
    last += 1;
    return send(last);
  });
  line = sent.catch(() => undefined);
  return sent;
}
