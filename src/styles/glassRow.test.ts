import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { greyFromOklch, over, type Rgb } from "@/lib/colorLaw";

// The glass row's material (SPEC_GLASS_ROW.md, СР6 to СР10).

const sheet = readFileSync("src/styles/glassRow.css", "utf8");
const globalSheet = readFileSync("src/styles/global.css", "utf8");

function token(name: string): string {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(sheet);
  if (!match) throw new Error(`glassRow.css has no ${name}`);
  return match[1]!.trim();
}

/** A token's value in each theme: the first is light's, the second dark's
 *  under the system's theme, then the chosen dark and the chosen light. */
function themed(name: string): { light: number; dark: number } {
  const values = [...sheet.matchAll(new RegExp(`${name}:\\s*([\\d.]+)%;`, "g"))].map((match) => Number.parseFloat(match[1]!) / 100);
  expect(values).toHaveLength(4);
  expect(values[2]).toBe(values[1]);
  expect(values[3]).toBe(values[0]);
  return { light: values[0]!, dark: values[1]! };
}
const TINT = themed("--glass-row-tint");
const LINE_SHARE = themed("--glass-row-line-share");

/** The palette's neutral steps (global.css). */
const THEMES = {
  light: { background: 1, foreground: 0.145 },
  dark: { background: 0.14, foreground: 0.985 },
} as const;

const BLACK: Rgb = greyFromOklch(0);
const WHITE: Rgb = greyFromOklch(1);

/** The system's radius over a zone of this height, as a share of the one
 *  over 52 pt: 2 at 52 pt and 2.4737 at 88 pt (SPEC_GLASS_ROW.md, СР6). */
const radiusShare = (height: number) => 1 + (height - 52) / 152;

describe("glass row material (SPEC_GLASS_ROW.md)", () => {
  it("holds the numbers fitted to the effect the system draws by itself (СР6, СР7, СР8)", () => {
    expect(token("--glass-row-saturation")).toBe("1.2");
    expect(token("--glass-row-layer-share")).toBe("0.8");
    expect(TINT).toEqual({ light: 0.76, dark: 0.69 });
    expect(LINE_SHARE).toEqual({ light: 0.1, dark: 0.07 });
    expect(sheet).toContain("border-bottom: 0.5px solid var(--glass-row-line);");
  });

  it("scales both blurs by the zone's height as the system scales its radius (СР6)", () => {
    expect(radiusShare(88) * 2).toBeCloseTo(2.4737, 4);
    for (const [suffix, height] of [["", 40], ["-two", 80]] as const) {
      expect(Number.parseFloat(token(`--glass-row-blur${suffix}`))).toBeCloseTo(4 * radiusShare(height), 1);
      expect(Number.parseFloat(token(`--glass-row-wide-blur${suffix}`))).toBeCloseTo(25 * radiusShare(height), 0);
    }
  });

  it("draws two layers of blur per pane, one of them under one plain gradient mask", () => {
    const plain = sheet.replace(/\/\*[\s\S]*?\*\//g, "");
    const firstRule = plain.slice(plain.indexOf("[data-glass-row-pane]::after {"), plain.indexOf("[data-glass-row-pane]::before {"));
    expect(firstRule).toContain("backdrop-filter: blur(var(--glass-row-blur)) saturate(var(--glass-row-saturation));");
    expect(firstRule).toContain("mask-image: var(--glass-row-fade);");
    // WebKit 279115 concerns a mask composed of several; one gradient is not.
    expect(plain).not.toMatch(/mask-composite|mask:/);
    for (const name of ["--glass-row-fade", "--glass-row-fade-two"]) {
      const stops = [...token(name).matchAll(/rgb\(0 0 0 \/ ([\d.]+)\)/g)].map((match) => Number(match[1]));
      expect(stops.length).toBeGreaterThan(2);
      expect(stops.at(-1)).toBe(0.45);
      expect(stops[0]).toBeGreaterThan(0.99);
      expect([...stops].sort((a, b) => b - a)).toEqual(stops);
    }
  });

  it("changes nothing of the row's text, icons and buttons", () => {
    const plain = sheet.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(plain).not.toMatch(/--muted-foreground|--muted-alpha|--surface\s*:|--foreground\s*:|(^|[\s;{])color\s*:|font-|--tertiary/);
  });

  it("is loaded by the app's stylesheet and acts only under the root's mark", () => {
    expect(globalSheet).toContain('@import "./glassRow.css";');
    const selectors = sheet
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("}")
      .map((rule) => rule.split("{")[0]!.trim())
      .filter((selector) => selector !== "" && !selector.startsWith("@media") && !/^:root(\[data-theme="(dark|light)"\])?$/.test(selector));
    for (const selector of selectors) {
      for (const part of selector.split(",")) {
        expect(part.trim()).toMatch(/^:root\[data-top-row-material="glass"\](\[data-reduce-transparency\])? /);
      }
    }
  });

  it("is solid under Reduce transparency by the root's mark exactly as by the media query (СР11)", () => {
    const plain = sheet.replace(/\/\*[\s\S]*?\*\//g, "");
    const media = /@media \(prefers-reduced-transparency: reduce\), \(prefers-contrast: more\) \{([\s\S]*)\}\s*$/.exec(plain);
    expect(media).not.toBeNull();
    const squeeze = (text: string) => text.replace(/\s+/g, " ").trim();
    const byQuery = squeeze(media![1]!);
    const marked = plain.slice(plain.indexOf(':root[data-top-row-material="glass"][data-reduce-transparency]'), media!.index);
    const byMark = squeeze(marked.replaceAll("[data-reduce-transparency]", ""));
    expect(byMark).toBe(byQuery);
    expect(byQuery).toContain("backdrop-filter: none;");
    expect(byQuery).toContain("background-color: var(--chrome);");
    expect(byQuery).toContain("border-bottom: 1px solid var(--border);");
  });

  it("the palette's steps this test counts with are the stylesheet's", () => {
    expect(globalSheet).toContain("--background: oklch(1 0 0);");
    expect(globalSheet).toContain("--foreground: oklch(0.145 0 0);");
    expect(globalSheet).toContain("--background: oklch(0.14 0 0);");
    expect(globalSheet).toContain("--foreground: oklch(0.985 0 0);");
  });

  it("the line's share of the foreground is the system's black and white within 0.004", () => {
    for (const themeName of ["light", "dark"] as const) {
      const theme = THEMES[themeName];
      const surface = over(greyFromOklch(theme.background), TINT[themeName], greyFromOklch(0.5));
      const system = themeName === "light" ? BLACK : WHITE;
      const ours = over(greyFromOklch(theme.foreground), LINE_SHARE[themeName], surface);
      const theirs = over(system, LINE_SHARE[themeName], surface);
      for (const channel of ["r", "g", "b"] as const) {
        expect(Math.abs(ours[channel] - theirs[channel])).toBeLessThan(0.004);
      }
    }
  });
});
