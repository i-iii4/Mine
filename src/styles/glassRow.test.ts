import { readdirSync, readFileSync } from "node:fs";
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

/** The share of what lies under the row that is seen through it (СР7), per
 *  theme: light's first, dark's under the system's theme, then the chosen
 *  dark and the chosen light. */
const THROUGH = (() => {
  const values = [...sheet.matchAll(/--glass-row-through:\s*([\d.]+);/g)].map((match) => Number(match[1]));
  expect(values).toHaveLength(4);
  expect(values[2]).toBe(values[1]);
  expect(values[3]).toBe(values[0]);
  return { light: values[0]!, dark: values[1]! };
})();
/** The page's glass, the menus' own (SPEC_GLASS_ROW.md, СР6): the two
 *  values the row's material names, and every value the app's stylesheets
 *  give them, whichever file holds them. */
const GLASS = (() => {
  const match = /backdrop-filter: blur\(var\((--[\w-]+)\)\) saturate\(var\((--[\w-]+)\)\);/.exec(sheet);
  if (!match) throw new Error("glassRow.css has no material");
  const sheets = readdirSync("src/styles").filter((name) => name.endsWith(".css")).map((name) => readFileSync(`src/styles/${name}`, "utf8"));
  const values = (name: string) => sheets.flatMap((text) => [...text.matchAll(new RegExp(`${name}:\\s*([^;]+);`, "g"))].map((found) => found[1]!.trim()));
  return { blur: match[1]!, saturation: match[2]!, blurs: values(match[1]!), saturations: values(match[2]!).map(Number) };
})();

/** The palette's neutral steps (global.css): the row's colour, and the
 *  surfaces the row's two panes lie over. */
const THEMES = {
  light: { row: 0.9847, line: 0.9394, sidebarLine: 0.9394, feed: 1, sidebar: 0.9949 },
  dark: { row: 0.17, line: 0.243, sidebarLine: 0.243, feed: 0.14, sidebar: 0.15 },
} as const;

/** The most the row lets through: the shares fitted to the system's effect
 *  (SPEC_GLASS_ROW.md, СР7). The row is never more transparent. */
const MOST = { light: 0.392, dark: 0.448 } as const;

const CHANNELS = ["r", "g", "b"] as const;
const map = (color: Rgb, fn: (value: number, channel: (typeof CHANNELS)[number]) => number): Rgb =>
  ({ r: fn(color.r, "r"), g: fn(color.g, "g"), b: fn(color.b, "b") });

/** The stylesheet's own steps for the tint (glassRow.css): the surface
 *  turned over, mixed with the row's colour at 1 : t, brought back. */
function tint(row: Rgb, under: Rgb, through: number): Rgb {
  const turned = map(under, (value) => 1 - value);
  const share = 1 / (1 + through);
  const mix = map(row, (value, channel) => value * share + turned[channel] * (1 - share));
  return map(mix, (value) => (value * (1 + through) - through) / (1 - through));
}

/** An element of the row over `content` as WebKit lays the layers: the
 *  blur of СР6 shows the content (blurred and saturated, which a plain grey
 *  does not change), and the element's tint of its own colour lies over it
 *  at 1 - t. */
function material(own: Rgb, under: Rgb, content: Rgb, through: number): Rgb {
  return over(tint(own, under, through), 1 - through, content);
}

/** CSS `saturate()` (Filter Effects, the feColorMatrix of `saturate`). */
function saturate(color: Rgb, amount: number): Rgb {
  const luma = 0.213 * color.r + 0.715 * color.g + 0.072 * color.b;
  return map(color, (value) => luma + amount * (value - luma));
}

describe("glass row material (SPEC_GLASS_ROW.md)", () => {
  it("is tuned by one number per theme, the share seen through, never more than today's (СР7)", () => {
    const plain = sheet.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(THROUGH.light).toBeGreaterThanOrEqual(0);
    expect(THROUGH.light).toBeLessThanOrEqual(MOST.light);
    expect(THROUGH.dark).toBeGreaterThanOrEqual(0);
    expect(THROUGH.dark).toBeLessThanOrEqual(MOST.dark);
    // No other number of the material differs by theme.
    expect(plain.match(/prefers-color-scheme|data-theme/g)).toHaveLength(3);
    for (const rule of plain.match(/(?:data-theme="(?:dark|light)"\]|prefers-color-scheme: dark\) \{\s*:root) \{[^}]*\}/g) ?? []) {
      expect(rule.match(/--[\w-]+:/g)).toEqual(["--glass-row-through:"]);
    }
    // The tint's share and the tint's colour follow from it.
    expect(token("--glass-row-tint-share")).toBe("calc((1 - var(--glass-row-through)) * 100%)");
    expect(token("--glass-row-under-turned")).toBe("color(from var(--glass-row-under, var(--glass-row-pane-color)) srgb calc(1 - r) calc(1 - g) calc(1 - b))");
    expect(token("--glass-row-mix")).toBe("color-mix(in srgb, var(--surface) calc(100% / (1 + var(--glass-row-through))), var(--glass-row-under-turned))");
    for (const channel of CHANNELS) {
      expect(plain).toContain(`calc((${channel} * (1 + var(--glass-row-through)) - var(--glass-row-through)) / (1 - var(--glass-row-through)))`);
    }
  });

  for (const [themeName, theme] of Object.entries(THEMES)) {
    for (const through of [0, 0.1, 0.2, 0.3, THROUGH[themeName as keyof typeof THROUGH], MOST[themeName as keyof typeof MOST]]) {
      for (const pane of ["feed", "sidebar"] as const) {
        it(`at ${through} seen through, ${themeName}, over the ${pane}'s plain surface the row is its own colour (СР7)`, () => {
          const row = greyFromOklch(theme.row);
          const under = greyFromOklch(theme[pane]);
          const result = material(row, under, under, through);
          for (const channel of CHANNELS) {
            expect(result[channel]).toBeCloseTo(row[channel], 12);
            // The tint is a colour the screen has.
            expect(tint(row, under, through)[channel]).toBeGreaterThanOrEqual(0);
            expect(tint(row, under, through)[channel]).toBeLessThanOrEqual(1);
          }
        });
      }
    }
  }

  // Every line of the row over what lies under it (СР8): the palette's line
  // over each pane, the sidebar's own line at the segment's edge over the
  // sidebar's panel's edge, and the row's line under that edge.
  for (const [themeName, theme] of Object.entries(THEMES)) {
    const lines = [
      ["the palette's line over the feed", theme.line, theme.feed],
      ["the palette's line over the sidebar", theme.line, theme.sidebar],
      ["the sidebar's line over the sidebar's edge", theme.sidebarLine, theme.sidebarLine],
      ["the row's line under the sidebar's edge", theme.line, theme.sidebarLine],
    ] as const;
    for (const [label, own, below] of lines) {
      it(`${themeName}, ${label} at rest is its own colour, the tint a colour the screen has (СР8)`, () => {
        const line = greyFromOklch(own);
        const under = greyFromOklch(below);
        for (const through of [0, 0.2, MOST[themeName as keyof typeof MOST]]) {
          const result = material(line, under, under, through);
          for (const channel of CHANNELS) {
            expect(result[channel]).toBeCloseTo(line[channel], 12);
            expect(tint(line, under, through)[channel]).toBeGreaterThanOrEqual(0);
            expect(tint(line, under, through)[channel]).toBeLessThanOrEqual(1);
          }
        }
      });
    }
  }

  it("tints every part and line from its own colour by one rule, and each paints the row's line under itself (СР8, СР17)", () => {
    expect(token("--glass-row-mix")).toBe("color-mix(in srgb, var(--surface) calc(100% / (1 + var(--glass-row-through))), var(--glass-row-under-turned))");
    expect(token("--glass-row-line-mix")).toBe("color-mix(in srgb, var(--top-row-line-color, var(--border)) calc(100% / (1 + var(--glass-row-through))), var(--glass-row-under-turned))");
    expect(token("--glass-row-row-line-mix")).toBe("color-mix(in srgb, var(--border) calc(100% / (1 + var(--glass-row-through))), var(--glass-row-under-turned))");
    expect(token("--top-row-fill")).toBe("transparent");
    const plain = sheet.replace(/\/\*[\s\S]*?\*\//g, "");
    const elements = ':root[data-top-row-material="glass"] [data-glass-row] :is([data-top-row-surface], [data-top-row-line]) {';
    const rule = plain.slice(plain.indexOf(elements), plain.indexOf("}", plain.indexOf(elements)));
    expect(rule).toContain("--top-row-fill: color-mix(in srgb, color(from var(--glass-row-mix) srgb var(--glass-row-unmix)) var(--glass-row-tint-share), transparent);");
    expect(rule).toContain("--top-row-line: color-mix(in srgb, color(from var(--glass-row-line-mix) srgb var(--glass-row-unmix)) var(--glass-row-tint-share), transparent);");
    expect(rule).toContain("--glass-row-row-line: color-mix(in srgb, color(from var(--glass-row-row-line-mix) srgb var(--glass-row-unmix)) var(--glass-row-tint-share), transparent);");
    expect(rule).toContain("box-shadow: 0 1px var(--glass-row-row-line);");
    // The material has no colour of its own: no layer of it paints.
    expect(plain).not.toMatch(/background(-image)?:|linear-gradient\(var/);
    // The sidebar's edge stops at the row: the panel is cut out of its edge's
    // column for the rows' height (СР8).
    expect(plain).toContain("clip-path: polygon(0 0, calc(100% - 1px) 0, calc(100% - 1px) var(--top-row-cover), 100% var(--top-row-cover), 100% 100%, 0 100%);");
    expect(plain).toContain("--glass-row-reach: 1px;");
    expect(plain).toContain("--glass-row-reach: calc(1px + var(--top-second-row-height));");
  });

  it("solid at 0 seen through: the tint is the row's colour whatever lies under (СР7)", () => {
    const row = greyFromOklch(THEMES.light.row);
    const result = material(row, greyFromOklch(THEMES.light.feed), greyFromOklch(0), 0);
    for (const channel of CHANNELS) expect(result[channel]).toBeCloseTo(row[channel], 12);
  });

  it("the saturation leaves a plain neutral surface as it is, and so does a blur", () => {
    expect(GLASS.saturations.length).toBeGreaterThan(0);
    for (const amount of GLASS.saturations) {
      for (const theme of Object.values(THEMES)) {
        for (const pane of ["feed", "sidebar"] as const) {
          const under = greyFromOklch(theme[pane]);
          const saturated = saturate(under, amount);
          // A blur is a weighted mean, and the mean of one value is that value.
          for (const channel of CHANNELS) expect(saturated[channel]).toBeCloseTo(under[channel], 12);
        }
      }
    }
  });

  it("lets content through at the share it is tuned to", () => {
    const theme = THEMES.light;
    const row = greyFromOklch(theme.row);
    const under = greyFromOklch(theme.feed);
    const black = material(row, under, greyFromOklch(0), THROUGH.light);
    const plain = material(row, under, under, THROUGH.light);
    expect(plain.r - black.r).toBeCloseTo(THROUGH.light * under.r, 12);
  });

  it("blurs evenly with the page's glass, the menus' own, over each whole pane (СР6)", () => {
    const plain = sheet.replace(/\/\*[\s\S]*?\*\//g, "");
    // The page has the glass the row takes: a radius and a saturation.
    expect(GLASS.blurs.length).toBeGreaterThan(0);
    expect(GLASS.saturations.length).toBeGreaterThan(0);
    // One layer blurs, the pane's own; it takes the page's glass and has
    // no number of its own, no mask and no share.
    const glass = `blur(var(${GLASS.blur})) saturate(var(${GLASS.saturation}))`;
    expect(GLASS.blur).not.toMatch(/glass-row/);
    expect(GLASS.saturation).not.toMatch(/glass-row/);
    expect(plain.match(/(-webkit-)?backdrop-filter:[^;]*;/g)).toEqual([`-webkit-backdrop-filter: ${glass};`, `backdrop-filter: ${glass};`]);
    const pane = ':root[data-top-row-material="glass"] [data-glass-row] [data-glass-row-pane]::before {';
    const rule = plain.slice(plain.indexOf(pane), plain.indexOf("}", plain.indexOf(pane)));
    expect(rule).toContain(`backdrop-filter: ${glass};`);
    expect(rule).toContain("bottom: calc(-1 * var(--glass-row-reach));");
    expect(plain).not.toMatch(/mask|opacity:|--glass-row-(sharp|blur|wide|fade|saturation)/);
    expect(plain).not.toContain("[data-glass-row-pane]::after");
    // No element is held for the material any more.
    expect(plain).not.toContain("data-glass-row-material");
    expect(globalSheet).not.toContain("data-glass-row-material");
  });

  it("names no part and no line of the row: the row's one fill and line are set once (СР17)", () => {
    const plain = sheet.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(plain.match(/--top-row-fill: transparent;/g)).toHaveLength(1);
    expect(plain.match(/--top-row-line: transparent;/g)).toHaveLength(1);
    // No part is made clear or hidden by its own selector.
    expect(plain).not.toMatch(/background(-color)?:\s*transparent|visibility:\s*hidden|border-bottom-width/);
    expect(plain).not.toMatch(/data-top-row-bar|data-sidebar-top-search-surface|data-app-top-sidebar-segment|data-top-chrome-search-separator|data-top-row-line=|data-top-row-surface=/);
    // The material's own corners are not a border: it follows the corners
    // of the box its pane stands in.
    expect(plain).not.toMatch(/border(-(?!radius:)[a-z]+)?:/);
    // The one shadow: the row's line under each part and line; none when
    // the row is solid.
    expect(new Set(plain.match(/box-shadow:[^;]*;/g))).toEqual(new Set(["box-shadow: 0 1px var(--glass-row-row-line);", "box-shadow: none;"]));
    // The rules that paint a part, a line, the line after the row and the
    // second row.
    expect(globalSheet).toContain("background-color: var(--top-row-fill, var(--surface));");
    expect(globalSheet).toContain("background-color: var(--top-row-line, var(--top-row-line-color, var(--border)));");
    expect(globalSheet).toContain("background-color: var(--top-row-line, var(--border));");
    expect(globalSheet).toContain("background-color: var(--top-row-fill, var(--chrome));");
    expect(globalSheet).toContain("box-shadow: 0 1px var(--top-row-line, var(--border));");
    // No fill is clipped short of its box: WebKit leaves such a fill's edge
    // between pixels, and two of them meeting there leave a seam.
    expect(globalSheet).not.toContain("background-clip: padding-box");
  });

  it("the page paints no part or line of its row itself: no zone or line class stands in App.tsx's rows (СР17)", () => {
    const app = readFileSync("src/App.tsx", "utf8");
    expect(app).not.toMatch(/["'` ]bg-(chrome|sidebar|border)["'` ]/);
    expect(app).not.toMatch(/border-sidebar-border|border-r /);
    // The row's parts: the row while the space opens and its pane, the
    // search's surface, the sidebar's segment while it is empty, the row,
    // the feed's pane, the row over the feed.
    expect(app.match(/data-top-row-surface=/g)?.length).toBe(7);
    // The row's lines: the search's line and the sidebar's edge in both rows.
    expect(app.match(/data-top-row-line=/g)?.length).toBe(3);
    const switcher = readFileSync("src/components/VaultSwitcher.tsx", "utf8");
    expect(switcher).toContain('data-top-row-surface={isTopChrome ? "" : undefined}');
  });

  it("names no surface under the rows: each takes the rows' cover itself (СР3)", () => {
    const section = sheet.slice(sheet.indexOf("── What lies under the row"), sheet.indexOf("── Reduce transparency")).replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors = [...section.matchAll(/([^{}]+)\{/g)].flatMap((match) => match[1]!.split(/,(?![^(]*\))/)).map((selector) => selector.trim()).filter((selector) => selector !== "" && !selector.startsWith("@property"));
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) {
      expect(selector).not.toMatch(/data-(grid|detail|graph|element|feed|metadata|open)/);
    }
    // The cover is a length that inherits, 0 where no row lies over a surface.
    expect(section).toMatch(/@property --top-row-cover \{\s*syntax: "<length>";\s*inherits: true;\s*initial-value: 0px;\s*\}/);
    // Under every pane the page's background, the sidebar's own under the
    // sidebar's: no pane is named for the colour of the surface under it.
    expect([...sheet.matchAll(/--glass-row-pane-color:\s*([^;]+);/g)].map((match) => match[1])).toEqual(["var(--background)", "var(--sidebar)"]);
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
      // A registered property is the page's, whatever the look: 0 under no row.
      .filter((selector) => selector !== "" && !selector.startsWith("@media") && !selector.startsWith("@property") && !/^:root(\[data-theme="(dark|light)"\])?$/.test(selector));
    for (const selector of selectors) {
      // Commas inside `:is()` join alternatives of one part.
      for (const part of selector.split(/,(?![^(]*\))/)) {
        expect(part.trim()).toMatch(/^:root\[data-top-row-material="glass"\](\[data-reduce-transparency\])?( |$)/);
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
    // The row's values go back to unset, so its parts are painted as in
    // the usual look; the material is not drawn.
    expect(byQuery).toContain("--top-row-fill: initial;");
    expect(byQuery).toContain("--top-row-line: initial;");
    expect(byQuery).toContain("content: none;");
  });

  it("the palette's steps this test counts with are the stylesheet's", () => {
    expect(globalSheet).toContain("--background: oklch(1 0 0);");
    expect(globalSheet).toContain("--sidebar: oklch(0.9949 0 0);");
    expect(globalSheet).toContain("--chrome: oklch(0.9847 0 0);");
    expect(globalSheet).toContain("--background: oklch(0.14 0 0);");
    expect(globalSheet).toContain("--sidebar: oklch(0.15 0 0);");
    expect(globalSheet).toContain("--chrome: oklch(0.17 0 0);");
    expect(globalSheet).toContain("--border: oklch(0.9394 0 0);");
    expect(globalSheet).toContain("--border: oklch(0.243 0 0);");
  });
});
