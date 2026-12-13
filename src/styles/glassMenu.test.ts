import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { greyFromOklch, over, type Rgb } from "@/lib/colorLaw";

// The glass menus (SPEC_GLASS_MENUS.md, ГМ1 to ГМ6), on a page and in the
// menu window (SPEC_MENU_WINDOW.md, МО75).

const sheet = readFileSync("src/styles/glassMenu.css", "utf8");
const rowSheet = readFileSync("src/styles/glassRow.css", "utf8");
const globalSheet = readFileSync("src/styles/global.css", "utf8");
const editorSheet = readFileSync("src/styles/editor.css", "utf8");
const plain = sheet.replace(/\/\*[\s\S]*?\*\//g, "");
const squeeze = (text: string) => text.replace(/\s+/g, " ").trim();

/** The share seen through the glass, per theme, as glassRow.css holds it:
 *  light's first, dark's under the system's theme (СР7). The menus have no
 *  number of their own (ГМ1). */
const THROUGH = (() => {
  const values = [...rowSheet.matchAll(/--glass-row-through:\s*([\d.]+);/g)].map((match) => Number(match[1]));
  return { light: values[0]!, dark: values[1]! };
})();
/** The most the glass lets through (SPEC_GLASS_ROW.md, СР7). */
const MOST = { light: 0.392, dark: 0.448 } as const;

/** The palette's steps (global.css): a menu's colour, its line, and the
 *  page's background, the plain surface the tint is worked from (ГМ3). */
const THEMES = {
  light: { menu: 0.9847, line: 0.9394, background: 1 },
  dark: { menu: 0.17, line: 0.243, background: 0.14 },
} as const;

const map = (color: Rgb, fn: (value: number, channel: keyof Rgb) => number): Rgb =>
  ({ r: fn(color.r, "r"), g: fn(color.g, "g"), b: fn(color.b, "b") });

/** The stylesheet's own steps for the tint, the row's (glassRow.css): the
 *  background turned over, mixed with the menu's colour at 1 : t, brought
 *  back. */
function tint(own: Rgb, under: Rgb, through: number): Rgb {
  const turned = map(under, (value) => 1 - value);
  const share = 1 / (1 + through);
  const mix = map(own, (value, channel) => value * share + turned[channel] * (1 - share));
  return map(mix, (value) => (value * (1 + through) - through) / (1 - through));
}

/** The rule of a selector, its body squeezed. */
function ruleOf(source: string, selector: string, from = 0): string {
  const start = source.indexOf(`${selector} {`, from);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  const open = source.indexOf("{", start);
  return squeeze(source.slice(open + 1, source.indexOf("}", open)));
}

const GLASS = ':root[data-top-row-material="glass"]:not([data-menu-panel])';
const PANEL = ':root[data-top-row-material="glass"][data-menu-panel] [data-floating-menu]';
/** The system's HUD material as measured (SPEC_GLASS_MENUS.md, ГМ2): the
 *  menu window's, which the page's blur repeats. */
const HUD = { blur: "30px", saturation: { light: "1.9", dark: "1.6" } } as const;

describe("glassMenu.css (SPEC_GLASS_MENUS.md)", () => {
  it("is loaded by the app's stylesheet after the row's, whose values it reads", () => {
    const row = globalSheet.indexOf('@import "./glassRow.css";');
    expect(row).toBeGreaterThanOrEqual(0);
    expect(globalSheet.indexOf('@import "./glassMenu.css";')).toBeGreaterThan(row);
    for (const name of ["--glass-row-through", "--glass-row-unmix", "--glass-row-tint-share"]) {
      expect(rowSheet, name).toMatch(new RegExp(`${name}:`));
    }
  });

  it("takes the share seen through from the row, and the blur and the saturation from the system's HUD material (ГМ1, ГМ2)", () => {
    expect(plain).not.toMatch(/--glass-row-through\s*:|--glass-menu-through/);
    expect(ruleOf(plain, ":root")).toBe(`--glass-menu-blur: ${HUD.blur}; --glass-menu-saturation: ${HUD.saturation.light};`);
    expect(ruleOf(plain, ':root[data-theme="dark"]')).toBe(`--glass-menu-saturation: ${HUD.saturation.dark};`);
    expect(ruleOf(plain, ':root[data-theme="light"]')).toBe(`--glass-menu-saturation: ${HUD.saturation.light};`);
    expect(squeeze(plain)).toContain(`@media (prefers-color-scheme: dark) { :root { --glass-menu-saturation: ${HUD.saturation.dark}; } }`);
    // No other number of a blur or a saturation.
    expect(plain.match(/\d+px/g)).toEqual([HUD.blur]);
    expect(ruleOf(plain, `${GLASS} [data-floating-menu]`)).toBe(
      "-webkit-backdrop-filter: blur(var(--glass-menu-blur)) saturate(var(--glass-menu-saturation)); backdrop-filter: blur(var(--glass-menu-blur)) saturate(var(--glass-menu-saturation));",
    );
  });

  it("works the fill and the line from the menu's own colours over the page's background, by the row's steps (ГМ3)", () => {
    const root = ruleOf(plain, `${GLASS},\n${PANEL}`);
    expect(root).toContain("--glass-menu-under-turned: color(from var(--background) srgb calc(1 - r) calc(1 - g) calc(1 - b));");
    for (const [value, own] of [["--glass-menu-fill", "--popover"], ["--glass-menu-line", "--border"]] as const) {
      expect(root).toContain(
        `${value}: color-mix(in srgb, color(from color-mix(in srgb, var(${own}) calc(100% / (1 + var(--glass-row-through))), var(--glass-menu-under-turned)) srgb var(--glass-row-unmix)) var(--glass-row-tint-share), transparent);`,
      );
    }
    expect(ruleOf(plain, `${GLASS} `.trimEnd())).toBe("--floating-menu-fill: var(--glass-menu-fill); --floating-menu-line: var(--glass-menu-line);");
  });

  for (const [themeName, theme] of Object.entries(THEMES) as [keyof typeof THEMES, (typeof THEMES)[keyof typeof THEMES]][]) {
    for (const through of [0, 0.1, 0.2, 0.3, THROUGH[themeName], MOST[themeName]]) {
      it(`at ${through} seen through, ${themeName}, over the page's background the menu and its line are their own colours (ГМ3)`, () => {
        const background = greyFromOklch(theme.background);
        for (const own of [greyFromOklch(theme.menu), greyFromOklch(theme.line)]) {
          const shown = over(tint(own, background, through), 1 - through, background);
          for (const channel of ["r", "g", "b"] as const) {
            expect(shown[channel]).toBeCloseTo(own[channel], 6);
            // The tint is a colour the screen has.
            expect(tint(own, background, through)[channel]).toBeGreaterThanOrEqual(0);
            expect(tint(own, background, through)[channel]).toBeLessThanOrEqual(1);
          }
        }
      });
    }
  }

  it("names no menu: the glass is a menu surface's by the role of its width (ГМ1)", () => {
    const selectors = [...plain.matchAll(/([^{}]+)\{/g)]
      .map((match) => match[1]!.trim())
      .filter((selector) => !selector.startsWith("@"))
      .flatMap((selector) => selector.split(","))
      .map((selector) => selector.trim());
    expect(selectors.length).toBe(17);
    for (const selector of selectors) {
      expect(selector).toMatch(
        /^(:root(\[data-theme="(dark|light)"\])?|:root\[data-top-row-material="glass"\]:not\(\[data-menu-panel\]\)(\[data-reduce-transparency\])?( \[data-floating-menu\])?|:root(\[data-top-row-material="glass"\])?\[data-menu-panel\](\[data-reduce-transparency\])? \[data-floating-menu\](\[data-menu-glass="(on|leaving)"\])?)$/,
      );
    }
    expect(plain).not.toMatch(/data-slot|mine-link-menu|cm-tooltip|tooltip/);
  });

  it("draws no backdrop in the menu window's page, whose window is clear: the system's material blurs there (ГМ5)", () => {
    for (const match of plain.matchAll(/([^{}]+)\{([^{}]*backdrop-filter: blur[^{}]*)\}/g)) {
      expect(match[1], "a blur's selector").toContain(":not([data-menu-panel])");
    }
    expect(readFileSync("menu-panel.html", "utf8")).toContain("data-menu-panel");
  });

  it("in the menu window shows the tint only on a surface the material lies under, coming in on the surfaces' motion and going at once (ГМ5)", () => {
    expect(squeeze(plain)).toContain('@property --glass-menu-share { syntax: "<number>"; inherits: false; initial-value: 0; }');
    // The surface's own rule, after the share is registered.
    expect(ruleOf(plain, PANEL, plain.indexOf("@property"))).toBe(
      "--floating-menu-fill: color-mix(in srgb, var(--popover), var(--glass-menu-fill) calc(var(--glass-menu-share) * 100%)); --floating-menu-line: color-mix(in srgb, var(--border), var(--glass-menu-line) calc(var(--glass-menu-share) * 100%));",
    );
    expect(ruleOf(plain, `${PANEL}[data-menu-glass="on"]`)).toBe(
      "--glass-menu-share: 1; transition: --glass-menu-share var(--motion-enter) var(--motion-surface-ease);",
    );
    // No transition back: the solid fill stands at once.
    expect(plain.match(/transition:/g)).toHaveLength(1);
    expect(ruleOf(plain, ':root[data-menu-panel] [data-floating-menu][data-menu-glass="leaving"]')).toBe("animation-play-state: paused;");
  });

  for (const [themeName, theme] of Object.entries(THEMES) as [keyof typeof THEMES, (typeof THEMES)[keyof typeof THEMES]][]) {
    it(`in the menu window, ${themeName}, each step of the tint's coming moves the menu's colour evenly toward the glass (ГМ5)`, () => {
      const background = greyFromOklch(theme.background);
      const own = greyFromOklch(theme.menu);
      const through = THROUGH[themeName];
      const glass = tint(own, background, through);
      // Over a material that comes out one level lighter than the page's
      // background, the glass moves the colour by `through` of that level.
      const material = map(background, (value) => value + 1 / 255);
      for (const share of [0, 0.25, 0.5, 0.75, 1]) {
        // color-mix in sRGB, premultiplied: the solid fill and the tint at
        // 1 - t, the share of the tint `share`.
        const alpha = (1 - share) + share * (1 - through);
        const premultiplied = map(own, (value, channel) => (1 - share) * value + share * (1 - through) * glass[channel]);
        const shown = map(premultiplied, (value, channel) => value + (1 - alpha) * material[channel]);
        for (const channel of ["r", "g", "b"] as const) {
          expect(shown[channel]).toBeCloseTo(own[channel] + (share * through) / 255, 9);
        }
      }
    });
  }

  it("every menu paints its fill and line with the two values, the usual look's colours when they are unset (ГМ3)", () => {
    const rules = [...globalSheet.matchAll(/\n\[data-floating-menu\] \{([^}]*)\}/g)].map((match) => squeeze(match[1]!));
    expect(rules).toContain("background-color: var(--floating-menu-fill, var(--popover)); border-color: var(--floating-menu-line, var(--border));");
    const linkMenu = ruleOf(editorSheet, ".mine-note-editor .cm-tooltip.cm-tooltip-autocomplete.mine-link-menu");
    expect(linkMenu).toContain("background-color: var(--floating-menu-fill, var(--popover));");
    expect(linkMenu).toContain("border: 1px solid var(--floating-menu-line, var(--border));");
    // The menu's zone stays the layer's: its rows lift from it as before.
    expect(linkMenu).toContain("--surface: var(--popover);");
    expect(plain).not.toMatch(/--surface\s*:|(^|[\s;{])color\s*:|--foreground|font-/);
  });

  it("is solid under Reduce transparency by the root's mark exactly as by the media query (ГМ6)", () => {
    const media = /@media \(prefers-reduced-transparency: reduce\), \(prefers-contrast: more\) \{([\s\S]*)\}\s*$/.exec(plain);
    expect(media).not.toBeNull();
    const byQuery = squeeze(media![1]!);
    const marked = plain.slice(plain.indexOf(`${GLASS}[data-reduce-transparency]`), media!.index);
    expect(squeeze(marked.replaceAll("[data-reduce-transparency]", ""))).toBe(byQuery);
    expect(byQuery).toContain("--floating-menu-fill: initial;");
    expect(byQuery).toContain("--floating-menu-line: initial;");
    expect(byQuery).toContain("backdrop-filter: none;");
    // Each comes after the glass rule it undoes, under the same selector.
    expect(media!.index).toBeGreaterThan(plain.indexOf(`${GLASS} [data-floating-menu]`));
    expect(plain.indexOf(`${GLASS}[data-reduce-transparency]`)).toBeGreaterThan(plain.indexOf(`${PANEL} {`));
  });

  it("the palette's steps this test counts with are the stylesheet's", () => {
    expect(globalSheet).toContain("--background: oklch(1 0 0);");
    expect(globalSheet).toContain("--popover: oklch(0.9847 0 0);");
    expect(globalSheet).toContain("--border: oklch(0.9394 0 0);");
    expect(globalSheet).toContain("--background: oklch(0.14 0 0);");
    expect(globalSheet).toContain("--popover: oklch(0.17 0 0);");
    expect(globalSheet).toContain("--border: oklch(0.243 0 0);");
  });
});
