import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const report = vi.fn((_over: boolean) => Promise.resolve());
vi.mock("@/lib/commands", () => ({ reportSourceVideoPointer: (over: boolean) => report(over) }));

type Module = typeof import("./sourceVideoPointer");

async function load(): Promise<Module> {
  vi.resetModules();
  return import("./sourceVideoPointer");
}

describe("the pointer over a source video frame (SPEC_MEDIA_ASSET_ACTIONS.md, «Меню видео источника»)", () => {
  let frame: HTMLIFrameElement;
  let surface: HTMLDivElement;

  beforeEach(() => {
    report.mockClear();
    surface = document.createElement("div");
    frame = document.createElement("iframe");
    surface.append(frame);
    document.body.append(surface);
  });

  afterEach(() => {
    surface.remove();
  });

  it("starts a document with no frame under the pointer, whatever the document before it said", async () => {
    await load();
    expect(report.mock.calls).toEqual([[false]]);
  });

  it("follows the frame element's pointerover and pointerout, sending only changes", async () => {
    const { trackSourceVideoFrame } = await load();
    const stop = trackSourceVideoFrame(frame);
    frame.dispatchEvent(new PointerEvent("pointerover"));
    frame.dispatchEvent(new PointerEvent("pointerover"));
    frame.dispatchEvent(new PointerEvent("pointerout"));
    expect(report.mock.calls).toEqual([[false], [true], [false]]);
    stop();
  });

  it("takes the pointer off at a right click the page itself receives, not at the replay of one in the frame", async () => {
    const { trackSourceVideoFrame, replaySourceVideoContextMenu } = await load();
    const stop = trackSourceVideoFrame(frame);
    frame.dispatchEvent(new PointerEvent("pointerover"));
    replaySourceVideoContextMenu(surface, 10, 10);
    expect(report.mock.calls).toEqual([[false], [true]]);
    document.body.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    expect(report.mock.calls).toEqual([[false], [true], [false]]);
    stop();
  });

  it("takes the pointer off when the frame leaves the page under it", async () => {
    const { trackSourceVideoFrame } = await load();
    const stop = trackSourceVideoFrame(frame);
    frame.dispatchEvent(new PointerEvent("pointerover"));
    stop();
    expect(report.mock.calls).toEqual([[false], [true], [false]]);
  });
});
