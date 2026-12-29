import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contrastRatio, greyFromOklch, over, rgbFromOklch, type Rgb } from "@/lib/colorLaw";

// The glass menus (SPEC_GLASS_MENUS.md, ГМ1 to ГМ6, ГМ9, ГМ10), on a page and in the
// menu window (SPEC_MENU_WINDOW.md, МО75).

const sheet = readFileSync("src/styles/glassMenu.css", "utf8");
const globalSheet = readFileSync("src/styles/global.css", "utf8");
const editorSheet = readFileSync("src/styles/editor.css", "utf8");
const plain = sheet.replace(/\/\*[\s\S]*?\*\//g, "");
const squeeze = (text: string) => text.replace(/\s+/g, " ").trim();

/** The share seen through a menu (ГМ1): one number of the menus' own. */
const SEEN = Number(/--glass-menu-seen:\s*([\d.]+);/.exec(sheet)![1]);
const THROUGH = { light: SEEN, dark: SEEN } as const;
/** The most the glass lets through: the system's own share (ГМ1). */
const MOST = { light: 0.392, dark: 0.448 } as const;

/** The palette's steps (global.css): a menu's colour, its line, and the
 *  page's background, the plain surface the tint is worked from (ГМ3). */
const THEMES = {
  light: { menu: 0.9847, line: 0.9394, background: 1 },
  dark: { menu: 0.17, line: 0.243, background: 0.14 },
} as const;

const map = (color: Rgb, fn: (value: number, channel: keyof Rgb) => number): Rgb =>
  ({ r: fn(color.r, "r"), g: fn(color.g, "g"), b: fn(color.b, "b") });

/** The stylesheet's own steps for the tint (ГМ3): the background turned
 *  over, mixed with the menu's colour at 1 : t, brought back. */
function tint(own: Rgb, under: Rgb, through: number): Rgb {
  const turned = map(under, (value) => 1 - value);
  const share = 1 / (1 + through);
  const mix = map(own, (value, channel) => value * share + turned[channel] * (1 - share));
  return map(mix, (value) => (value * (1 + through) - through) / (1 - through));
}

/** The share a menu's line is laid at over its fill (ГМ9), as glassMenu.css
 *  holds it. */
const LINE_SHARE = Number(/--glass-menu-line-share:\s*([\d.]+);/.exec(sheet)![1]);

/** The stylesheet's own steps for the line's colour (ГМ9): the menu's colour
 *  turned over, mixed with the line's at 1 : (1 - a), brought back; that is
 *  popover + (border - popover) / a. */
function lineColor(menu: Rgb, line: Rgb, share: number): Rgb {
  const turned = map(menu, (value) => 1 - value);
  const weight = 1 / (2 - share);
  const mix = map(line, (value, channel) => value * weight + turned[channel] * (1 - weight));
  return map(mix, (value) => (value * (2 - share) - (1 - share)) / share);
}

/** The rule of a selector, its body squeezed. */
function ruleOf(source: string, selector: string, from = 0): string {
  const start = source.indexOf(`${selector} {`, from);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  const open = source.indexOf("{", start);
  return squeeze(source.slice(open + 1, source.indexOf("}", open)));
}

const GLASS = ":root:not([data-menu-panel])";
const PANEL = ":root[data-menu-panel] [data-floating-menu]";
/** The system's HUD material as measured (SPEC_GLASS_MENUS.md, ГМ2): the
 *  menu window's, which the page's blur repeats. */
const HUD = { blur: "30px", saturation: { light: "1.9", dark: "1.6" } } as const;
/** What the HUD material lays over its blur (SPEC_MENU_WINDOW.md, МО80, the
 *  dump of its layers): its fill's grey and alpha, and its tone, a darken
 *  in the light appearance and a lighten in the dark, as the bounds it
 *  holds the colour between. `seen` is what the fill leaves seen. */
const MATERIAL = {
  light: { fill: 0.9646, seen: 0.52, floor: 0, ceiling: 0.96 },
  dark: { fill: 0.1569, seen: 0.6, floor: 0.08, ceiling: 1 },
} as const;
const materialRule = (theme: keyof typeof MATERIAL) =>
  `--glass-menu-material-seen: ${MATERIAL[theme].seen}; --glass-menu-material-fill: ${MATERIAL[theme].fill}; --glass-menu-material-floor: ${MATERIAL[theme].floor}; --glass-menu-material-ceiling: ${MATERIAL[theme].ceiling};`;
/** The material over a plain `under`, channel by channel: its fill over
 *  what it blurs, at `seen`, held by its tone. */
const material = (under: Rgb, theme: keyof typeof MATERIAL): Rgb => {
  const m = MATERIAL[theme];
  return map(under, (value) => Math.min(m.ceiling, Math.max(m.floor, value * m.seen + m.fill * (1 - m.seen))));
};

/** The text that is weaker than a menu's own (ГМ10), per theme: the
 *  secondary text's share of the text's colour, and the shades of the
 *  destructive and the detaching rows. */
const TEXT = {
  light: { muted: "64.1%", destructive: "oklch(0.4205 0.171 28.7)", detach: "oklch(0.406 0.092 62.6)" },
  dark: { muted: "var(--muted-alpha)", destructive: "oklch(0.8395 0.087 28.7)", detach: "oklch(0.837 0.114 62.6)" },
} as const;
const textRule = (theme: keyof typeof TEXT) =>
  `--glass-menu-muted: color-mix(in srgb, var(--foreground) ${TEXT[theme].muted}, transparent); --glass-menu-destructive: ${TEXT[theme].destructive}; --glass-menu-detach: ${TEXT[theme].detach};`;

describe("glassMenu.css (SPEC_GLASS_MENUS.md)", () => {
  it("is loaded by the app's three pages with menus after global.css, and not by global.css, so the clipper's menus stay solid", () => {
    for (const page of ["src/main.tsx", "src/menuPanel/main.tsx", "src/settings/main.tsx"]) {
      expect(readFileSync(page, "utf8"), page).toMatch(/import "(@|\.)\/styles\/global\.css";\nimport "\1\/styles\/glassMenu\.css";/);
    }
    expect(globalSheet).not.toMatch(/@import[^;]*glassMenu/);
  });

  it("holds one share seen through, and the blur and the saturation of the system's HUD material (ГМ1, ГМ2)", () => {
    expect(plain.match(/--glass-menu-seen\s*:/g)).toHaveLength(1);
    expect(SEEN).toBeGreaterThan(0);
    expect(SEEN).toBeLessThanOrEqual(Math.min(MOST.light, MOST.dark));
    // On a page as it is, in the menu window over the material (ГМ5).
    const throughs = [...plain.matchAll(/--glass-menu-through:([^;]*);/g)].map((match) => match[1]!.trim());
    expect(throughs).toEqual(["var(--glass-menu-seen)", "calc(var(--glass-menu-seen) / var(--glass-menu-material-seen))"]);
    const light = `--glass-saturation: ${HUD.saturation.light}; ${materialRule("light")} ${textRule("light")}`;
    const dark = `--glass-saturation: ${HUD.saturation.dark}; ${materialRule("dark")} ${textRule("dark")}`;
    expect(ruleOf(plain, ":root")).toBe(`--glass-menu-seen: ${SEEN}; --glass-blur: ${HUD.blur}; ${light}`);
    expect(ruleOf(plain, ':root[data-theme="dark"]')).toBe(dark);
    expect(ruleOf(plain, ':root[data-theme="light"]')).toBe(light);
    expect(squeeze(plain)).toContain(`@media (prefers-color-scheme: dark) { :root { ${dark} } }`);
    // No other number of a blur: the two of 1 px ask whether the page has one.
    expect(plain.match(/\d+px/g)).toEqual([HUD.blur, "1px", "1px"]);
    expect(ruleOf(plain, `${GLASS} [data-floating-menu]`)).toBe(
      "-webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturation)); backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturation));",
    );
  });

  it("works the fill from the menu's own colour over the page's background (ГМ3)", () => {
    const root = ruleOf(plain, `${GLASS},\n${PANEL}`);
    expect(root).toContain("--glass-menu-tint-share: calc((1 - var(--glass-menu-through)) * 100%);");
    for (const channel of ["r", "g", "b"]) {
      expect(root).toContain(`calc((${channel} * (1 + var(--glass-menu-through)) - var(--glass-menu-through)) / (1 - var(--glass-menu-through)))`);
    }
    expect(root).toContain("--glass-menu-under-turned: color(from var(--glass-menu-under) srgb calc(1 - r) calc(1 - g) calc(1 - b));");
    expect(root).toContain(
      "--glass-menu-fill: color-mix(in srgb, color(from color-mix(in srgb, var(--popover) calc(100% / (1 + var(--glass-menu-through))), var(--glass-menu-under-turned)) srgb var(--glass-menu-unmix)) var(--glass-menu-tint-share), transparent);",
    );
    // On a page: t over the page's background, where the page has a blur.
    expect(plain.indexOf(`${GLASS} {`)).toBeGreaterThan(plain.indexOf("@supports (backdrop-filter: blur(1px))"));
    expect(ruleOf(plain, GLASS)).toBe("--glass-menu-through: var(--glass-menu-seen); --glass-menu-under: var(--background); --floating-menu-fill: var(--glass-menu-fill); --floating-menu-line: var(--glass-menu-line);");
  });

  for (const [themeName, theme] of Object.entries(THEMES) as [keyof typeof THEMES, (typeof THEMES)[keyof typeof THEMES]][]) {
    for (const through of [0, 0.1, 0.2, 0.3, THROUGH[themeName], MOST[themeName]]) {
      it(`at ${through} seen through, ${themeName}, over the page's background the menu is its own colour (ГМ3)`, () => {
        const background = greyFromOklch(theme.background);
        for (const own of [greyFromOklch(theme.menu)]) {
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

  it("names no menu: the glass is a menu surface's by the role of its width, and the settings window's navigation (ГМ1, ГМ11)", () => {
    const selectors = [...plain.matchAll(/([^{}]+)\{/g)]
      .map((match) => match[1]!.trim())
      .filter((selector) => !selector.startsWith("@"))
      .flatMap((selector) => selector.split(","))
      .map((selector) => selector.trim());
    expect(selectors.length).toBe(33);
    for (const selector of selectors) {
      expect(selector).toMatch(
        /^(:root(\[data-theme="(dark|light)"\])?|:root:not\(\[data-menu-panel\]\)(\[data-reduce-transparency\])?( \[data-floating-menu\])?|:root\[data-menu-panel\](\[data-reduce-transparency\])? \[data-floating-menu\](\[data-menu-glass(="(on|held|solid)")?\](:not\(\[data-menu-glass="read"\]\))?)?|:root\[data-menu-panel\] \[data-menu-leaving\]|(:root(\[data-reduce-transparency\])? )?\[data-floating-menu\]|:root\[data-nav-glass\](\[data-reduce-transparency\])? \[data-settings-nav\])$/,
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

  it("in the menu window works the tint out on a marked surface, leaves its painting to the backend, and keeps an unseen one out of sight (ГМ5)", () => {
    // The surface's own rule, after the one it shares with a page's menus.
    const panelRule = ruleOf(plain, PANEL, plain.indexOf(`${PANEL} {`) + 1);
    expect(panelRule).toContain("--glass-menu-through: calc(var(--glass-menu-seen) / var(--glass-menu-material-seen));");
    expect(panelRule).toContain(
      "--glass-menu-under: color(from var(--background) srgb " +
        ["r", "g", "b"].map((channel) => `clamp(var(--glass-menu-material-floor), calc(${channel} * var(--glass-menu-material-seen) + var(--glass-menu-material-fill) * (1 - var(--glass-menu-material-seen))), var(--glass-menu-material-ceiling))`).join(" ") +
        ");",
    );
    expect(panelRule).not.toContain("--floating-menu-fill");
    expect(ruleOf(plain, `${PANEL}[data-menu-glass]`)).toBe("--floating-menu-fill: var(--glass-menu-fill); --floating-menu-line: var(--glass-menu-line);");
    // The backend's: no fill, border or shadow on the page; the separators
    // keep the line. Handed over: opaque, the shadow the backend's.
    expect(ruleOf(plain, `${PANEL}[data-menu-glass="on"],\n${PANEL}[data-menu-glass="held"]`)).toBe("--floating-menu-fill: transparent; --floating-menu-edge: transparent;");
    expect(ruleOf(plain, `${PANEL}[data-menu-glass="solid"]`)).toBe("--floating-menu-fill: initial; --floating-menu-line: initial;");
    expect(ruleOf(plain, ':root[data-menu-panel] [data-floating-menu][data-menu-glass]:not([data-menu-glass="read"])')).toBe("box-shadow: none;");
    expect(squeeze(globalSheet)).toContain("border-color: var(--floating-menu-edge, var(--floating-menu-line, var(--border)));");
    expect(ruleOf(plain, `${PANEL}[data-menu-glass="held"]`, plain.lastIndexOf(`${PANEL}[data-menu-glass="held"]`))).toBe("opacity: 0;");
    // One motion, the surface's own (SPEC_MENU_WINDOW.md, МО76).
    expect(plain).not.toMatch(/transition(?!: none;)|animation|@property/);
    expect(ruleOf(plain, PANEL, plain.lastIndexOf(`${PANEL} {`))).toBe("transition: none;");
    expect(ruleOf(plain, ":root[data-menu-panel] [data-menu-leaving]")).toBe("transform: var(--menu-leaving-place) !important;");
  });

  for (const [themeName, theme] of Object.entries(THEMES) as [keyof typeof THEMES, (typeof THEMES)[keyof typeof THEMES]][]) {
    it(`in the menu window, ${themeName}, through the menu t is seen, through its line t * (1 - a), and over the page's background the menu and its line are their own colours (ГМ5, ГМ9)`, () => {
      const background = greyFromOklch(theme.background);
      const through = THROUGH[themeName];
      const seen = MATERIAL[themeName].seen;
      // The tint lets through t / seen of the material, which lets through
      // `seen` of what it blurs.
      const panelThrough = through / seen;
      expect(panelThrough * seen).toBeCloseTo(through, 12);
      const under = material(background, themeName);
      const own = greyFromOklch(theme.menu);
      const ownLine = greyFromOklch(theme.line);
      const glass = tint(own, under, panelThrough);
      const glassLine = lineColor(own, ownLine, LINE_SHARE);
      for (const channel of ["r", "g", "b"] as const) {
        expect(glass[channel]).toBeGreaterThanOrEqual(0);
        expect(glass[channel]).toBeLessThanOrEqual(1);
      }
      const alpha = 1 - panelThrough;
      const shown = (ground: Rgb) => map(glass, (value, channel) => alpha * value + panelThrough * material(ground, themeName)[channel]);
      const shownLine = (ground: Rgb) => map(glassLine, (value, channel) => LINE_SHARE * value + (1 - LINE_SHARE) * shown(ground)[channel]);
      for (const channel of ["r", "g", "b"] as const) {
        // Within a level of 255 of its own colour; by the formula, exact.
        expect(Math.abs(shown(background)[channel] - own[channel])).toBeLessThan(1e-9);
        expect(Math.abs(shownLine(background)[channel] - ownLine[channel])).toBeLessThan(1e-9);
      }
      // What lies under the window moves the menu by t, over grounds the
      // material's tone does not hold; the line by t * (1 - a).
      const low = map(background, () => 0.3);
      const high = map(background, () => 0.6);
      expect((shown(high).r - shown(low).r) / 0.3).toBeCloseTo(through, 9);
      expect((shownLine(high).r - shownLine(low).r) / 0.3).toBeCloseTo(through * (1 - LINE_SHARE), 9);
    });
  }

  it("every menu paints its fill and line with the two values, the solid menu's colours when they are unset (ГМ3)", () => {
    const rules = [...globalSheet.matchAll(/\n\[data-floating-menu\] \{([^}]*)\}/g)].map((match) => squeeze(match[1]!));
    expect(rules).toContain("background-color: var(--floating-menu-fill, var(--popover)); border-color: var(--floating-menu-edge, var(--floating-menu-line, var(--border)));");
    const linkMenu = ruleOf(editorSheet, ".mine-note-editor .cm-tooltip.cm-tooltip-autocomplete.mine-link-menu");
    expect(linkMenu).toContain("background-color: var(--floating-menu-fill, var(--popover));");
    expect(linkMenu).toContain("border: 1px solid var(--floating-menu-line, var(--border));");
    // The menu's zone stays the layer's: its rows lift from it as before.
    expect(linkMenu).toContain("--surface: var(--popover);");
    expect(plain).not.toMatch(/--surface\s*:|(^|[\s;{])color\s*:|--foreground\s*:|font-/);
  });

  it("a closed menu keeps the last frame of its leaving until it is off the page (МО77)", () => {
    expect(ruleOf(globalSheet, '[data-floating-menu][data-state="closed"]')).toBe("animation-fill-mode: forwards;");
  });

  it("every line of a menu takes one colour, the menu's line, and the palette's where no menu sets it (ГМ9)", () => {
    expect(squeeze(globalSheet)).toContain("--color-menu-line: var(--floating-menu-line, var(--border));");
    // No rule finds a line by what its element is called.
    expect(globalSheet).not.toMatch(/\[data-floating-menu\]\s+\[role=/);
  });

  it("lays every line of a menu over its whole fill, one value at the share a (ГМ9)", () => {
    const root = ruleOf(plain, `${GLASS},\n${PANEL}`);
    expect(root).toContain(
      "--glass-menu-line: color-mix(in srgb, color(from color-mix(in srgb, var(--border) calc(100% / (2 - var(--glass-menu-line-share))), color(from var(--popover) srgb calc(1 - r) calc(1 - g) calc(1 - b))) srgb " +
        ["r", "g", "b"].map((channel) => `calc((${channel} * (2 - var(--glass-menu-line-share)) - (1 - var(--glass-menu-line-share))) / var(--glass-menu-line-share))`).join(" ") +
        ") calc(var(--glass-menu-line-share) * 100%), transparent);",
    );
    // One share for both appearances, a value of its own.
    expect([...plain.matchAll(/--glass-menu-line-share:/g)]).toHaveLength(1);
    // No surface paints its fill by parts: the fill stays whole under its
    // border and its lines.
    expect(plain).not.toMatch(/background-(color|image|position|size|clip)\s*:/);
  });

  it("a is the least share that keeps the line's colour a colour in both appearances (ГМ9)", () => {
    const least = (Object.values(THEMES) as (typeof THEMES)[keyof typeof THEMES][]).map((theme) => {
      const menu = greyFromOklch(theme.menu).r;
      const line = greyFromOklch(theme.line).r;
      // Darker than the menu, the colour goes to black; lighter, to white.
      return line < menu ? (menu - line) / menu : (line - menu) / (1 - menu);
    });
    expect(LINE_SHARE).toBeGreaterThanOrEqual(Math.max(...least));
    expect(LINE_SHARE).toBe(Math.ceil(Math.max(...least) * 100) / 100);
  });

  for (const [themeName, theme] of Object.entries(THEMES) as [keyof typeof THEMES, (typeof THEMES)[keyof typeof THEMES]][]) {
    for (const through of [THROUGH[themeName], MOST[themeName]]) {
      it(`${themeName}, at ${through} seen through: a line over the fill is the palette's line over the page's background, and lets through t * (1 - a) (ГМ9)`, () => {
        const background = greyFromOklch(theme.background);
        const menu = greyFromOklch(theme.menu);
        const own = greyFromOklch(theme.line);
        const line = lineColor(menu, own, LINE_SHARE);
        for (const channel of ["r", "g", "b"] as const) {
          expect(line[channel]).toBeGreaterThanOrEqual(0);
          expect(line[channel]).toBeLessThanOrEqual(1);
        }
        const fill = tint(menu, background, through);
        const shown = (ground: Rgb) => over(line, LINE_SHARE, over(fill, 1 - through, ground));
        for (const channel of ["r", "g", "b"] as const) expect(shown(background)[channel]).toBeCloseTo(own[channel], 9);
        const black = { r: 0, g: 0, b: 0 };
        const white = { r: 1, g: 1, b: 1 };
        expect(shown(white).r - shown(black).r).toBeCloseTo(through * (1 - LINE_SHARE), 9);
      });
    }
  }

  for (const [themeName, theme] of Object.entries(THEMES) as [keyof typeof THEMES, (typeof THEMES)[keyof typeof THEMES]][]) {
    it(`${themeName}: every text of a menu reads at 4.5:1 over the worst content, on a plain row and on the highlighted one (ГМ10)`, () => {
      expect(ruleOf(plain, "\n[data-floating-menu]")).toBe("--muted-foreground: var(--glass-menu-muted); --destructive: var(--glass-menu-destructive); --detach: var(--glass-menu-detach);");
      const { foreground, mutedShare, highlight, worst } = {
        light: { foreground: 0.145, mutedShare: 0.641, highlight: 0.041, worst: 0 },
        dark: { foreground: 0.985, mutedShare: 0.6928, highlight: 0.0525, worst: 1 },
      }[themeName];
      const text = greyFromOklch(foreground);
      const menu = tint(greyFromOklch(theme.menu), greyFromOklch(theme.background), SEEN);
      const plainRow = over(menu, 1 - SEEN, { r: worst, g: worst, b: worst });
      const shade = (value: string) => {
        const [lightness, chroma, hue] = /oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)/.exec(value)!.slice(1).map(Number) as [number, number, number];
        return rgbFromOklch(lightness, chroma, hue);
      };
      for (const row of [plainRow, over(text, highlight, plainRow)]) {
        for (const color of [text, over(text, mutedShare, row), shade(TEXT[themeName].destructive), shade(TEXT[themeName].detach)]) {
          expect(contrastRatio(color, row)).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }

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
