import { beforeEach, describe, expect, it, vi } from "vitest";

const core = vi.hoisted(() => ({ tauri: true }));
const backend = vi.hoisted(() => ({
  read: vi.fn<() => Promise<boolean>>(),
  heard: null as null | ((event: { payload: { reduce_transparency: boolean } }) => void),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => core.tauri }));
vi.mock("./commands", () => ({ displayReduceTransparency: backend.read }));
vi.mock("./pageEvents", () => ({
  listenPage: vi.fn(async (_event: string, handler: (event: { payload: { reduce_transparency: boolean } }) => void) => {
    backend.heard = handler;
    return () => {};
  }),
}));

import { listenPage } from "./pageEvents";
import {
  REDUCE_TRANSPARENCY_ATTRIBUTE,
  REDUCE_TRANSPARENCY_STORAGE_KEY,
  applyReduceTransparency,
  installReduceTransparency,
} from "./reduceTransparency";

const marked = () => document.documentElement.hasAttribute(REDUCE_TRANSPARENCY_ATTRIBUTE);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("reduce transparency (SPEC_GLASS_MENUS.md, ГМ6)", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute(REDUCE_TRANSPARENCY_ATTRIBUTE);
    core.tauri = true;
    backend.read.mockReset();
    backend.heard = null;
    vi.mocked(listenPage).mockClear();
  });

  it("marks the root while the option is on and keeps the value for the next page", () => {
    applyReduceTransparency(true);
    expect(marked()).toBe(true);
    expect(localStorage.getItem(REDUCE_TRANSPARENCY_STORAGE_KEY)).toBe("true");

    applyReduceTransparency(false);
    expect(marked()).toBe(false);
    expect(localStorage.getItem(REDUCE_TRANSPARENCY_STORAGE_KEY)).toBeNull();
  });

  it("takes the last heard value for the first frame, then the backend's answer", async () => {
    localStorage.setItem(REDUCE_TRANSPARENCY_STORAGE_KEY, "true");
    backend.read.mockResolvedValue(false);
    installReduceTransparency();
    expect(marked()).toBe(true);

    await settle();
    expect(marked()).toBe(false);
  });

  it("follows the backend's event for every change", async () => {
    backend.read.mockResolvedValue(false);
    installReduceTransparency();
    await settle();
    expect(listenPage).toHaveBeenCalledWith("display-options-changed", expect.any(Function));

    backend.heard!({ payload: { reduce_transparency: true } });
    expect(marked()).toBe(true);
    backend.heard!({ payload: { reduce_transparency: false } });
    expect(marked()).toBe(false);
  });

  it("keeps a change heard before the first answer, which is the older of the two", async () => {
    let answer: (value: boolean) => void = () => {};
    backend.read.mockReturnValue(new Promise<boolean>((resolve) => { answer = resolve; }));
    installReduceTransparency();
    await settle();
    backend.heard!({ payload: { reduce_transparency: true } });
    answer(false);
    await settle();
    expect(marked()).toBe(true);
  });

  it("asks nothing outside the app: the page keeps the last heard value", () => {
    core.tauri = false;
    installReduceTransparency();
    expect(backend.read).not.toHaveBeenCalled();
    expect(marked()).toBe(false);
  });
});
