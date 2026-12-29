import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "./agentAccess.js";
import "./agentClip.js";
import type { AgentClipParts, PageLook } from "./agentClip.types";

const look = (href: string, page: Partial<PageLook> = {}): PageLook => ({
  href, visible: true, width: 1200, height: 800, textLength: 5_000, media: 0, busy: false,
  loginField: false, passwordField: false, ...page,
});

// The pages as sites showed them to a browser without a login on 27.12.2026
// (SPEC_AGENT_CLIP.md, АК7).
describe("a login in place of the page", () => {
  it.each([
    ["GitHub", "https://github.com/settings/profile",
      look("https://github.com/login?return_to=x", { loginField: true, passwordField: true, textLength: 282 })],
    ["Tumblr, which asks for the email alone", "https://www.tumblr.com/dashboard",
      look("https://www.tumblr.com/login?redirect_to=x", { loginField: true, textLength: 1_146 })],
    ["Hacker News, at the same address", "https://news.ycombinator.com/submit",
      look("https://news.ycombinator.com/submit", { loginField: true, passwordField: true, textLength: 132 })],
  ])("is recognised: %s", (_site, asked, page) => {
    expect(MineAgentClip.asksToLogIn(asked, page)).toBe(true);
  });

  it.each([
    ["a page with content and a login form beside it", "https://example.com/post",
      look("https://example.com/post", { loginField: true, passwordField: true })],
    ["Pinterest, which moves to another host and keeps the content", "https://www.pinterest.com/pinterest/",
      look("https://ar.pinterest.com/pinterest/", { textLength: 900 })],
    ["the login page itself, asked for by its address", "https://github.com/login",
      look("https://github.com/login", { loginField: true, passwordField: true, textLength: 282 })],
  ])("is not: %s", (_site, asked, page) => {
    expect(MineAgentClip.asksToLogIn(asked, page)).toBe(false);
  });
});

describe("the connection of a profile", () => {
  let stored: Record<string, unknown>;
  let alarmed: (alarm: { name: string }) => void;
  const alarms = { create: vi.fn(async () => undefined), clear: vi.fn(async () => true), get: vi.fn(async () => undefined) };
  const ask = vi.fn<AgentClipParts["ask"]>();
  const tell = vi.fn<AgentClipParts["tell"]>();

  function worker(filesOfRunningBuild: AgentClipParts["filesOfRunningBuild"] = async () => "same") {
    return MineAgentClip.create({
      ask, tell, filesOfRunningBuild, anotherBuild: "", updateWaits: "",
      isReadable: () => true, openClipper: async () => "overlay", clipperIsOpen: async () => false,
      holdUpdate: (work) => work(),
    });
  }
  beforeEach(() => {
    vi.useFakeTimers();
    stored = {};
    ask.mockReset().mockResolvedValue({ ok: true });
    alarms.create.mockClear();
    vi.stubGlobal("chrome", {
      alarms: { ...alarms, onAlarm: { addListener: (listener: typeof alarmed) => { alarmed = listener; } } },
      storage: { local: { get: async () => stored, set: async (values: Record<string, unknown>) => { Object.assign(stored, values); } } },
    });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("opens by itself and names the profile by the number it keeps", async () => {
    await worker().start();
    const { profile } = stored.mineAgentAccess as { profile: string };
    expect(profile).toMatch(/^[0-9a-f]{8}$/);
    expect(ask).toHaveBeenLastCalledWith({ action: "agent_listen", enabled: true, profile });
  });

  it("ends a command that shows no sign of work for a minute", async () => {
    const agents = worker(() => new Promise(() => undefined));
    await agents.start();
    agents.fromHelper({ agent_command: { id: 7, request: { url: null } } });
    await vi.advanceTimersByTimeAsync(59_999);
    expect(tell).not.toHaveBeenCalledWith(expect.objectContaining({ result: expect.anything() }));
    await vi.advanceTimersByTimeAsync(1);
    expect(tell).toHaveBeenLastCalledWith({ action: "agent_report", id: 7, result: expect.objectContaining({ ok: false, code: 5 }) });
  });

  it("comes back after a break with a pause that grows from 1 to 60 seconds", async () => {
    const agents = worker();
    await agents.start();
    await vi.advanceTimersByTimeAsync(0);
    ask.mockClear().mockResolvedValue({ ok: false, code: "native_unavailable" });
    agents.connectionLost();
    for (const seconds of [1, 2, 4, 8, 16]) {
      const asked = ask.mock.calls.length;
      await vi.advanceTimersByTimeAsync(seconds * 1_000 - 1);
      expect(ask).toHaveBeenCalledTimes(asked);
      await vi.advanceTimersByTimeAsync(1);
      expect(ask).toHaveBeenCalledTimes(asked + 1);
    }
    // The browser stops the worker before a longer pause ends: an alarm wakes it.
    expect(alarms.create).toHaveBeenLastCalledWith("mine-agent-listen", { when: Date.now() + 32_000 });
    alarmed({ name: "mine-agent-listen" });
    await vi.advanceTimersByTimeAsync(0);
    expect(alarms.create).toHaveBeenLastCalledWith("mine-agent-listen", { when: Date.now() + 60_000 });
  });
});
