import { expect, it, vi } from "vitest";
import { reportElements } from "./elementReports";

/// SPEC_TABS.md, В10; SPEC_DRAG_ACTIONS.md, ДП12: the backend takes no report
/// numbered below one it has.
it("sends each report once the one before was taken, its number above it, a failed one holding nothing up", async () => {
  const sent: number[] = [];
  let taken = () => undefined as void;
  const first = reportElements((seq) => {
    sent.push(seq);
    return new Promise<void>((resolve) => {
      taken = resolve;
    });
  });
  const second = reportElements((seq) => {
    sent.push(seq);
    return Promise.reject(new Error("gone"));
  });
  const third = reportElements(async (seq) => {
    sent.push(seq);
    return "answer";
  });
  second.catch(() => undefined);
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  taken();
  await first;
  await expect(second).rejects.toThrow("gone");
  await expect(third).resolves.toBe("answer");
  const [one] = sent;
  expect(sent).toEqual([one, one! + 1, one! + 2]);
});
