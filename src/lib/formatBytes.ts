// Decimal base (1 KB = 1000 B) — the macOS Finder convention, so sizes shown
// in Mine match what the user sees in Finder for the same files
// (SPEC_SETTINGS_WINDOW.md, решение Р-7).

/** A size as its number and its unit, the parts `formatBytes` joins. */
export interface ByteParts {
  value: string;
  unit: "B" | "KB" | "MB" | "GB";
}

export function byteParts(bytes: number): ByteParts {
  if (bytes >= 1_000_000_000) return { value: (bytes / 1_000_000_000).toFixed(1), unit: "GB" };
  if (bytes >= 1_000_000) return { value: (bytes / 1_000_000).toFixed(1), unit: "MB" };
  if (bytes >= 1_000) return { value: String(Math.round(bytes / 1_000)), unit: "KB" };
  return { value: String(bytes), unit: "B" };
}

export function formatBytes(bytes: number): string {
  const { value, unit } = byteParts(bytes);
  return `${value} ${unit}`;
}

/**
 * How much of a whole is done: the unit once when both sizes share it
 * (`120.4 of 289.1 MB`), each its own otherwise (`850 KB of 289.1 MB`).
 * The done part never reads past the whole (SPEC_CLIPPER.md, Х4).
 */
export function formatBytesOf(done: number, total: number): string {
  const part = byteParts(Math.min(done, total));
  const whole = byteParts(total);
  return part.unit === whole.unit
    ? `${part.value} of ${whole.value} ${whole.unit}`
    : `${part.value} ${part.unit} of ${whole.value} ${whole.unit}`;
}
