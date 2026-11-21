// The browser's focus ring, where it still shows, named in Mine's log
// (DESIGN_SYSTEM.md, «Своя рамка фокуса у каждого элемента»; 21.11.2026):
// the element, where it stands and what brought the ring, without the
// page's text; once per focus; nothing for an element with a look of its own.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { FOCUS_RING_LOG, installFocusRingLog } from "./focusRingLog";

/** WebKit's computed ring: `outline-style: auto` on `elements`, as on an
 *  element with no focus look of its own. */
function ringOn(elements: Set<Element>) {
  const computed = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    const style = computed(element, pseudo);
    if (!elements.has(element)) return style;
    return new Proxy(style, {
      get(target, property) {
        if (property === "outlineStyle") return "auto";
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
  });
}

function logLines(): string[] {
  return vi.mocked(invoke).mock.calls
    .filter(([command]) => command === "plugin:log|log")
    .map(([, args]) => (args as { message: string }).message);
}

let stop: () => void = () => undefined;

beforeEach(() => {
  vi.mocked(invoke).mockClear();
  document.body.innerHTML = `
    <div data-detail-scroll="card-secret" tabindex="-1">
      <div data-article-body="">
        <p>Private words of the article</p>
        <a id="plain" href="https://example.com" class="mt-2 underline">Private link text</a>
        <button id="own" type="button">Own look</button>
      </div>
    </div>`;
  stop = installFocusRingLog();
});

afterEach(() => {
  stop();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("the focus ring log", () => {
  it("names an element that shows the browser's ring as the focus comes, with where it stands and no text", async () => {
    const link = document.getElementById("plain") as HTMLAnchorElement;
    ringOn(new Set([link]));
    link.focus();
    await Promise.resolve();
    const lines = logLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(new RegExp(`^${FOCUS_RING_LOG}: a \\.mt-2 underline in div\\[data-article-body\\] in div\\[tabindex=-1\\]\\[data-detail-scroll\\], as the focus came from outside the page, the last input the pointer$`));
    expect(lines[0]).not.toMatch(/Private|secret|example\.com/);
  });

  it("names the focused element when a key brings the ring, once per focus", async () => {
    const link = document.getElementById("plain") as HTMLAnchorElement;
    link.focus();
    expect(logLines()).toEqual([]);
    ringOn(new Set([link]));
    link.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", bubbles: true }));
    link.dispatchEvent(new KeyboardEvent("keyup", { key: "a", bubbles: true }));
    await Promise.resolve();
    const lines = logLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/, after the key Shift$/);
    // A new focus names it again.
    (document.getElementById("own") as HTMLButtonElement).focus();
    link.focus();
    await Promise.resolve();
    expect(logLines()).toHaveLength(2);
  });

  it("does not name a character the person typed", async () => {
    const link = document.getElementById("plain") as HTMLAnchorElement;
    link.focus();
    ringOn(new Set([link]));
    link.dispatchEvent(new KeyboardEvent("keyup", { key: "q", bubbles: true }));
    await Promise.resolve();
    expect(logLines()[0]).toMatch(/, after the key a character key$/);
  });

  it("does not name an emoji or a letter outside the basic plane the person typed", async () => {
    const link = document.getElementById("plain") as HTMLAnchorElement;
    for (const key of ["😀", "𝒜"]) {
      link.blur();
      link.focus();
      ringOn(new Set([link]));
      link.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
      await Promise.resolve();
    }
    const lines = logLines();
    expect(lines.some((line) => line.includes("😀") || line.includes("𝒜"))).toBe(false);
  });

  it("writes nothing for an element with a focus look of its own, nor after it stops", async () => {
    (document.getElementById("own") as HTMLButtonElement).focus();
    document.activeElement?.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", bubbles: true }));
    stop();
    const link = document.getElementById("plain") as HTMLAnchorElement;
    ringOn(new Set([link]));
    link.focus();
    await Promise.resolve();
    expect(logLines()).toEqual([]);
  });
});
