// A new document asks background for the clip of the overlay its tab had open
// through the probe background registers while some tab keeps a clip; the
// page reader asks nothing (SPEC_CLIPPER.md, «Доработки после живого
// просмотра», Р7; «Скрипты страницы по требованию», СП3).
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

const probe = readFileSync("extension/lib/openClipProbe.js", "utf8");
const reader = readFileSync("extension/content.js", "utf8");
const youtubeScript = readFileSync("extension/lib/youtubeSource.js", "utf8");

/// A page of tab B running `script`, in its top frame or in a frame inside it.
function page(script: string, options: { frame?: boolean } = {}) {
  const dom = new JSDOM("<html><body><p>Page B</p></body></html>", { url: "https://b.example/other" });
  const sent: Array<Record<string, unknown>> = [];
  const chrome = {
    runtime: {
      id: "test",
      sendMessage: vi.fn((message: Record<string, unknown>, callback?: (response: unknown) => void) => {
        sent.push(message);
        callback?.({ ok: true, mode: "overlay" });
      }),
      onMessage: { addListener: () => undefined },
      lastError: undefined,
    },
    // The list of tabs with a kept clip names this tab.
    storage: { session: { get: vi.fn(async (key: string) => ({ [key]: [5] })) } },
  };
  const window = options.frame ? Object.create(dom.window, { top: { value: {} } }) : dom.window;
  runInNewContext(script, {
    window, document: dom.window.document, URL, chrome, fetch: vi.fn(), console,
    setTimeout, clearTimeout, Node: dom.window.Node, CustomEvent: dom.window.CustomEvent,
  });
  const restores = () => sent.filter((message) => message.action === "restoreOpenClip");
  return { dom, chrome, restores };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the probe asks for the clip of its tab's overlay", () => {
  it("asks background once the page loads", async () => {
    const tab = page(probe);
    await settle();
    expect(tab.restores()).toEqual([{ target: "background", action: "restoreOpenClip" }]);
  });

  it("asks again when the page comes back from the history cache, not on an ordinary show", async () => {
    const tab = page(probe);
    await settle();
    const shown = new tab.dom.window.Event("pageshow");
    Object.defineProperty(shown, "persisted", { value: true });
    tab.dom.window.dispatchEvent(shown);
    await settle();
    expect(tab.restores()).toHaveLength(2);
    tab.dom.window.dispatchEvent(new tab.dom.window.Event("pageshow"));
    await settle();
    expect(tab.restores()).toHaveLength(2);
  });

  it("asks nothing from a frame inside the page", async () => {
    const tab = page(probe, { frame: true });
    await settle();
    expect(tab.restores()).toHaveLength(0);
  });
});

describe("the page reader leaves the kept clip to the probe", () => {
  it("asks nothing as it starts, even while a tab keeps a clip", async () => {
    const tab = page(`${youtubeScript}\n${reader}`);
    await settle();
    expect(tab.restores()).toHaveLength(0);
    expect(tab.chrome.storage.session.get).not.toHaveBeenCalled();
  });
});
