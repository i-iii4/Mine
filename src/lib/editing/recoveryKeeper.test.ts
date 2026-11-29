import { describe, expect, it, vi } from "vitest";
import { RecoveryKeeper, type KeepRequest } from "./recoveryKeeper";

// SPEC_EDITING.md, Л3.10: keeps go one at a time, only the newest waiting
// text is written, a discard waits for the keep under way and drops a
// waiting one.

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("RecoveryKeeper (Л3.10)", () => {
  it("writes the newest of the texts that waited, into the session's one copy", async () => {
    const first = deferred<string>();
    const keep = vi.fn((request: KeepRequest<string>) => (request.copy === null ? first.promise : Promise.resolve(request.copy)));
    const keeper = new RecoveryKeeper<string>({ keep, discard: vi.fn(async () => undefined), failed: vi.fn() });
    void keeper.keep("Note", "a", "conflict");
    void keeper.keep("Note", "ab", "conflict");
    await Promise.resolve();
    // The first keep is under way with the newest text asked so far.
    expect(keep).toHaveBeenCalledTimes(1);
    void keeper.keep("Note", "abc", "conflict");
    void keeper.keep("Note", "abcd", "conflict");
    first.resolve("Note copy.md");
    await keeper.settled();
    expect(keep.mock.calls.map(([request]) => [request.body, request.copy])).toEqual([
      ["ab", null],
      ["abcd", "Note copy.md"],
    ]);
    expect(keeper.kept).toBe(true);
  });

  it("discards after the keep under way, and drops a keep that waited", async () => {
    const first = deferred<string>();
    const keep = vi.fn(() => first.promise);
    const discard = vi.fn(async () => undefined);
    const keeper = new RecoveryKeeper<string>({ keep, discard, failed: vi.fn() });
    void keeper.keep("Note", "a", "conflict");
    await Promise.resolve();
    void keeper.keep("Note", "ab", "conflict");
    void keeper.discard();
    first.resolve("Note copy.md");
    await keeper.settled();
    expect(keep).toHaveBeenCalledTimes(1);
    expect(discard).toHaveBeenCalledWith("Note copy.md");
    expect(keeper.kept).toBe(false);
  });

  it("keeps nothing to discard without a copy, and says a failed keep", async () => {
    const failed = vi.fn();
    const discard = vi.fn(async () => undefined);
    const keeper = new RecoveryKeeper<string>({ keep: vi.fn(async () => Promise.reject(new Error("disk full"))), discard, failed });
    await keeper.keep("Note", "a", "read_only");
    expect(failed).toHaveBeenCalledWith("keep", expect.any(Error));
    await keeper.discard();
    expect(discard).not.toHaveBeenCalled();
    expect(keeper.kept).toBe(false);
  });
});
