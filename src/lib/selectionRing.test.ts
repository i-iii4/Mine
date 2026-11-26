import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/// Element states (SPEC_ELEMENT_STATES.md): keyboard focus colours the element's own
/// frame (its line and its media's outline, --element-frame-color) with --border-accent and washes a picture; a chosen collection's
/// highlight colours the border only. Pointer hover adds no border and no wash, only the element's
/// buttons. Selection uses the brighter --feed-selection-frame, never draws
/// outside the element, and outranks every other state.
describe("element state styles", () => {
  // Comments mention selectors too; only the rules count.
  const css = readFileSync("src/styles/global.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = css.split("}");
  const ruleFor = (selectorPart: string, declaration: string) =>
    rules.some((element) => element.includes(selectorPart) && element.includes(declaration));

  it("gives keyboard focus and the collection highlight the accent border", () => {
    expect(ruleFor('[data-feed-grid-item-focused="true"] [data-element-slug]', "--element-frame-color: var(--border-accent)")).toBe(true);
    expect(ruleFor('[data-feed-grid-item-collection-lit="true"] [data-element-slug]', "--element-frame-color: var(--border-accent)")).toBe(true);
  });

  it("draws the frame's line over what the frame holds, clipped at the line's middle", () => {
    expect(ruleFor("[data-feed-element-frame]::after {", "border: 1px solid var(--element-frame-color)")).toBe(true);
    expect(ruleFor("[data-feed-element-frame]::after {", "z-index: 1")).toBe(true);
    expect(ruleFor("[data-feed-element-frame]::after {", "border-color var(--element-frame-fade")).toBe(true);
    expect(ruleFor("[data-feed-element-frame] {", "--element-frame-line-radius: max(0px, calc(var(--element-frame-outer-radius) - 0.5px))")).toBe(true);
  });

  it("draws the media outline as the frame's ring mirrored, in its colour and fade, rising with the media (Д20)", () => {
    expect(ruleFor("[data-element-media-outline] {", "border: 1px solid var(--element-frame-color)")).toBe(true);
    expect(ruleFor("[data-element-media-outline] {", "border-radius: var(--element-frame-outer-radius)")).toBe(true);
    expect(ruleFor("[data-element-media-outline] {", "clip-path: inset(var(--media-outline-half) 0 0 0)")).toBe(true);
    expect(ruleFor("[data-element-media-outline] {", "border-color var(--element-frame-fade")).toBe(true);
    expect(ruleFor('[data-element-lift-pinned] [data-element-media-outline="on-lift"]', "translateY(calc(-1 * var(--element-lift)))")).toBe(true);
  });

  it("keyboard focus lights the frame's outer line alone: the media's outline keeps its resting colour (Д20)", () => {
    const rule = rules.find((element) => element.includes('[data-feed-grid-focus-mode="true"] [data-feed-grid-item-focused="true"]:not(') && element.includes("[data-element-media-outline] {"))!;
    expect(rule).toContain("border-color: var(--border)");
    // A selected element and a collection's highlight keep the outline on the frame's colour.
    expect(rule).toContain('[data-feed-grid-item-selected="true"]');
    expect(rule).toContain('[data-feed-grid-item-collection-lit="true"]');
    // The frame's resting colour is that same token, and only the colour changes.
    expect(ruleFor("[data-feed-element-frame] {", "--element-frame-color: var(--border)")).toBe(true);
    const declarations = rule.slice(rule.lastIndexOf("{") + 1).split(";").map((part) => part.trim()).filter(Boolean);
    expect(declarations).toEqual(["border-color: var(--border)"]);
  });

  it("leaves pointer hover without a border or a wash", () => {
    expect(css).not.toMatch(/\[data-feed-grid-item[^\]]*\]:hover/);
  });

  it("marks a selected element with its own border in the bright colour", () => {
    expect(ruleFor('[data-feed-grid-item-selected="true"] [data-element-slug]', "--element-frame-color: var(--feed-selection-frame)")).toBe(true);
    expect(css).not.toContain("[data-feed-grid-selection-frame]");
    expect(css).not.toContain("--feed-selection-ring");
  });

  it("lets selection outrank keyboard focus and the collection highlight", () => {
    const count = (selector: string) => (selector.match(/\[/g) ?? []).length;
    const selectorOf = (part: string, declaration: string) => {
      const element = rules.find((candidate) => candidate.includes(part) && candidate.includes(declaration))!;
      return element.slice(element.lastIndexOf("\n\n") + 2, element.indexOf("{")).split(",").find((line) => line.includes(part))!;
    };
    const selected = selectorOf('[data-feed-grid-item-selected="true"] [data-element-slug]', "--feed-selection-frame");
    const focused = selectorOf('[data-feed-grid-item-focused="true"] [data-element-slug]', "--border-accent");
    expect(count(selected)).toBeGreaterThan(count(focused));
  });

  it("washes pictures when focused or selected", () => {
    for (const state of [
      '[data-feed-grid-item-selected="true"]',
      '[data-feed-grid-item-focused="true"]',
    ]) {
      expect(ruleFor(`${state} [data-element-media-clip] > [data-element-lift="window"]::after`, "opacity: 1")).toBe(true);
    }
  });

  it("washes a picture on its media window, with the focus token", () => {
    expect(ruleFor('[data-element-media-clip] > [data-element-lift="window"]::after {', "background: var(--graphic-element-focus-overlay)")).toBe(true);
    expect(ruleFor('[data-element-media-clip] > [data-element-lift="window"]::after {', "opacity: 0")).toBe(true);
  });

  it("keeps the frame clip a stacking context, or the media's outline would rise over the frame's line", () => {
    expect(ruleFor("[data-element-media-outline] {", "z-index: 2")).toBe(true);
    expect(ruleFor("[data-feed-element-frame]::after {", "z-index: 1")).toBe(true);
    expect(readFileSync("src/components/FeedElement.tsx", "utf8")).toMatch(/ELEMENT_FRAME_CLIP_CLASS =\s*"relative isolate /);
  });

  it("lights a chosen collection's elements with the border only, never the wash (С3, С7)", () => {
    expect(ruleFor('[data-feed-grid-item-collection-lit="true"] [data-element-media-clip] > [data-element-lift="window"]::after', "opacity: 1")).toBe(false);
  });
});
