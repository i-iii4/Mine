import { describe, expect, it } from "vitest";
import { formatBytes, formatBytesOf } from "./formatBytes";

describe("formatBytes", () => {
  it("uses the decimal base so sizes match Finder", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(999)).toBe("999 B");
    expect(formatBytes(1_000)).toBe("1 KB");
    expect(formatBytes(52_000)).toBe("52 KB");
    expect(formatBytes(999_499)).toBe("999 KB");
    expect(formatBytes(1_000_000)).toBe("1.0 MB");
    expect(formatBytes(2_400_000)).toBe("2.4 MB");
    expect(formatBytes(1_000_000_000)).toBe("1.0 GB");
    expect(formatBytes(4_200_000_000)).toBe("4.2 GB");
  });
});

describe("formatBytesOf", () => {
  it("names the unit once when both sizes share it, each its own otherwise", () => {
    expect(formatBytesOf(120_400_000, 289_100_000)).toBe("120.4 of 289.1 MB");
    expect(formatBytesOf(850_000, 289_100_000)).toBe("850 KB of 289.1 MB");
    expect(formatBytesOf(0, 289_100_000)).toBe("0 B of 289.1 MB");
  });

  it("never reads past the whole", () => {
    expect(formatBytesOf(300_000_000, 289_100_000)).toBe("289.1 of 289.1 MB");
  });
});
