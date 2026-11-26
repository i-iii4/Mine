import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { present, sourceSection } from "./background.fixtures";
// The worker's dist/legacy-names.js is this module.
import "./popup/lib/legacyNames";

type NativeResponse = Record<string, unknown>;
const checkId = "dd830aea-79ae-4b2e-9e09-66c37c70f96c";
const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "background.js"), "utf8");
// Execute the actual native transport and the checks it reads the helper's
// answers through; unrelated tab/capture listeners need no mocks.
const values = sourceSection(source, "// ── Values from outside this worker", "function isContentScriptCompatible");
const transport = sourceSection(source, "// ── Native messaging", "async function broadcastChannelsChanged");
// The worker imports it before its own code (К4).
const extensionBuild = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "lib/extensionBuild.js"), "utf8");

function nativeTransport() {
  let respond: (message: NativeResponse) => void = () => undefined;
  let disconnect = () => undefined;
  const port = {
    onMessage: { addListener: (listener: typeof respond) => { respond = listener; } },
    onDisconnect: { addListener: (listener: typeof disconnect) => { disconnect = listener; } },
    postMessage: vi.fn<(message: NativeResponse) => void>(),
  };
  const connectNative = vi.fn(() => port);
  const warn = vi.fn();
  const context = createContext({
    MineLegacyNames: globalThis.MineLegacyNames,
    HOST_NAME: "test.mine",
    // A worker always has storage; no update is pending here.
    chrome: { runtime: { connectNative }, storage: { session: { get: async () => ({}) } } },
    console: { warn },
    crypto: { randomUUID: () => checkId },
    setTimeout, clearTimeout,
  });
  runInContext(extensionBuild, context);
  runInContext(values, context);
  runInContext(transport, context);
  const send = (action: string): Promise<NativeResponse> =>
    runInContext(`sendNativeMessage({action:${JSON.stringify(action)}})`, context);
  return { send, respond: (message: NativeResponse) => respond(message), disconnect: () => disconnect(), port, connectNative, warn };
}

describe("native connection-check acknowledgement", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

  it("acknowledges only a successful correlated status, without changing its response", async () => {
    const host = nativeTransport();
    const result = host.send("get_status");
    const status = { _messageId: 1, ok: true, connected: true, vaultConfigured: false, features: ["connection_check_v1"] };
    host.respond(status);
    await expect(result).resolves.toEqual(status);
    expect(host.port.postMessage.mock.calls[1]?.[0]).toEqual({ action: "confirm_connection_check", check_id: checkId, _messageId: 2 });
    host.respond({ _messageId: 2, ok: false, code: "connection_check_failed" });
    await Promise.resolve();
    expect(host.warn).toHaveBeenCalledOnce();
    expect(host.connectNative).toHaveBeenCalledOnce();
  });

  it.each([
    { ok: false, connected: true, features: ["connection_check_v1"] },
    { ok: true, connected: false, features: ["connection_check_v1"] },
    { ok: true, connected: true, features: [] },
  ])("does not send a write to an unavailable or older host: %j", async (status) => {
    const host = nativeTransport();
    const result = host.send("get_status");
    host.respond({ ...status, _messageId: 1 });
    await result;
    expect(host.port.postMessage).toHaveBeenCalledOnce();
  });

  it("does not let a lost ACK delay or acknowledge a save", async () => {
    const host = nativeTransport();
    const status = host.send("get_status");
    host.respond({ _messageId: 1, ok: true, connected: true, features: ["connection_check_v1"] });
    await status;
    const save = host.send("save_element");
    host.respond({ _messageId: 3, ok: true, outcome: "committed", slug: "Element" });
    await expect(save).resolves.toMatchObject({ outcome: "committed", slug: "Element" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(host.warn).toHaveBeenCalledOnce();
    expect(host.port.postMessage).toHaveBeenCalledTimes(3);
  });

  it("never ACKs an uncorrelated status or reconnects to write diagnostics", async () => {
    const host = nativeTransport();
    const status = host.send("get_status");
    host.respond({ _messageId: 999, ok: true, connected: true, features: ["connection_check_v1"] });
    expect(host.port.postMessage).toHaveBeenCalledOnce();
    // The status goes once more to a new connection (К4, 25.11.2026); that
    // one breaks too, and the clipper hears it.
    host.disconnect();
    expect(host.connectNative).toHaveBeenCalledTimes(2);
    expect(host.port.postMessage).toHaveBeenCalledTimes(2);
    host.disconnect();
    await expect(status).resolves.toMatchObject({ code: "native_disconnected" });
    host.respond({ _messageId: 1, ok: true, connected: true, features: ["connection_check_v1"] });
    expect(host.connectNative).toHaveBeenCalledTimes(2);
    expect(host.port.postMessage).toHaveBeenCalledTimes(2);
  });
});

describe("a Save waits as long as the helper works (SPEC_DEEP_AUDIT.md, Н9)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

  async function helperWith(features: string[]) {
    const host = nativeTransport();
    const status = host.send("get_status");
    host.respond({ _messageId: 1, ok: true, connected: true, features });
    await status;
    const save = host.send("save_element");
    let settled = false;
    void save.then(() => { settled = true; });
    const sent = present(host.port.postMessage.mock.calls.at(-1), "the Save request")[0];
    return { host, save, sent, settled: async () => { await Promise.resolve(); await Promise.resolve(); return settled; } };
  }

  it("asks for signs of work and waits while they come, however long the save", async () => {
    const { host, save, sent, settled } = await helperWith(["save_progress_v1"]);
    expect(sent._progress).toBe(true);
    for (let minute = 0; minute < 10; minute += 1) {
      await vi.advanceTimersByTimeAsync(50_000);
      host.respond({ _messageId: sent._messageId, progress: true });
    }
    expect(await settled()).toBe(false);
    host.respond({ _messageId: sent._messageId, ok: true, outcome: "committed", slug: "Element" });
    await expect(save).resolves.toMatchObject({ outcome: "committed", slug: "Element" });
    expect(host.warn).not.toHaveBeenCalled();
  });

  it("gives up a minute after the last sign of work", async () => {
    const { host, save, sent, settled } = await helperWith(["save_progress_v1"]);
    await vi.advanceTimersByTimeAsync(59_000);
    host.respond({ _messageId: sent._messageId, progress: true });
    await vi.advanceTimersByTimeAsync(59_000);
    expect(await settled()).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(save).resolves.toMatchObject({ code: "native_timeout", outcome: "unknown" });
  });

  it("keeps the old three minutes for a helper that sends no signs", async () => {
    const { save, settled } = await helperWith([]);
    await vi.advanceTimersByTimeAsync(179_000);
    expect(await settled()).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(save).resolves.toMatchObject({ code: "native_timeout", outcome: "unknown" });
  });
});

describe("helper replaced during a session (SPEC_CLIPPER.md, К4)", () => {
  function replaceableTransport() {
    const ports: Array<{
      respond: (message: NativeResponse) => void;
      postMessage: Mock<(message: NativeResponse) => void>;
      disconnect: Mock<() => void>;
    }> = [];
    const connectNative = vi.fn(() => {
      const entry = {
        respond: (_message: NativeResponse): void => undefined,
        postMessage: vi.fn<(message: NativeResponse) => void>(),
        disconnect: vi.fn<() => void>(),
      };
      ports.push(entry);
      return {
        onMessage: { addListener: (listener: (message: NativeResponse) => void) => { entry.respond = listener; } },
        onDisconnect: { addListener: () => undefined },
        postMessage: entry.postMessage,
        disconnect: entry.disconnect,
      };
    });
    const context = createContext({
      MineLegacyNames: globalThis.MineLegacyNames,
      HOST_NAME: "test.mine",
      chrome: { runtime: { connectNative } },
      console: { warn: vi.fn() },
      crypto: { randomUUID: () => checkId },
      setTimeout, clearTimeout,
    });
    runInContext(extensionBuild, context);
    runInContext(values, context);
    runInContext(transport, context);
    const send = (action: string): Promise<NativeResponse> =>
      runInContext(`sendNativeMessage({action:${JSON.stringify(action)}})`, context);
    return { send, ports, connectNative };
  }

  it("reconnects to the new helper and sends every unanswered request again, once", async () => {
    const host = replaceableTransport();
    const save = host.send("save_element");
    const status = host.send("get_status");
    const old = present(host.ports[0], "the first helper");
    old.respond({ _messageId: 1, ok: false, code: "host_replaced", outcome: "not_committed" });
    await vi.waitFor(() => expect(host.connectNative).toHaveBeenCalledTimes(2));
    expect(old.disconnect).toHaveBeenCalledOnce();
    const fresh = present(host.ports[1], "the new helper");
    await vi.waitFor(() => expect(fresh.postMessage).toHaveBeenCalledTimes(2));
    const sent = fresh.postMessage.mock.calls.map(([message]) => message);
    expect(sent.map((message) => message.action)).toEqual(["save_element", "get_status"]);
    fresh.respond({ _messageId: sent[0]?._messageId, ok: true, outcome: "committed" });
    fresh.respond({ _messageId: sent[1]?._messageId, ok: true, connected: true, features: [] });
    await expect(save).resolves.toMatchObject({ outcome: "committed" });
    await expect(status).resolves.toMatchObject({ connected: true });
  });

  it("does not loop when the new helper is replaced too", async () => {
    const host = replaceableTransport();
    const status = host.send("get_status");
    present(host.ports[0], "the first helper").respond({ _messageId: 1, ok: false, code: "host_replaced", outcome: "not_committed" });
    await vi.waitFor(() => expect(host.ports[1]?.postMessage).toHaveBeenCalledOnce());
    present(host.ports[1], "the new helper").respond({ _messageId: 2, ok: false, code: "host_replaced", outcome: "not_committed" });
    await expect(status).resolves.toMatchObject({ code: "host_replaced", outcome: "not_committed" });
    expect(host.connectNative).toHaveBeenCalledTimes(2);
  });
});

describe("extension update applies itself (SPEC_CLIPPER.md, К4)", () => {
  // `ownBuild` is the build written into the worker's code
  // (dist/build-identity.js); `onDisk` is what a file read now would answer:
  // the copy an update has already replaced.
  function updatableTransport(
    ownBuild: string | null,
    stored: Record<string, unknown> = {},
    open: { pages?: number; overlays?: boolean[] } = {},
    onDisk: string | null = ownBuild,
  ) {
    let respond: (message: NativeResponse) => void = () => undefined;
    const local = { ...stored };
    const session: Record<string, unknown> = {};
    const reload = vi.fn();
    const overlays = open.overlays ?? [];
    const tabs = {
      query: async () => overlays.map((_, id) => ({ id })),
      sendMessage: async (id: number) => ({ open: overlays[id] }),
    };
    const port = {
      onMessage: { addListener: (listener: typeof respond) => { respond = listener; } },
      onDisconnect: { addListener: () => undefined },
      postMessage: vi.fn<(message: NativeResponse) => void>(),
    };
    const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ buildId: onDisk, commit: "c" }) }));
    // The clips kept for tabs and the openings that wait for the reload belong
    // to the clipper part of the worker, which background.messaging.test.ts
    // runs whole; here they only report that the reload reached them.
    const carryKeptClips = vi.fn(async () => undefined);
    const tellOpeningsHeldByClipper = vi.fn(async () => undefined);
    const context = createContext({
      MineLegacyNames: globalThis.MineLegacyNames,
      carryKeptClips, tellOpeningsHeldByClipper, dropCarriedClips: async () => undefined,
      HOST_NAME: "test.mine",
      chrome: {
        runtime: {
          connectNative: () => port,
          getURL: (path: string) => `chrome-extension://id/${path}`,
          getContexts: async () => Array.from({ length: open.pages ?? 0 }, () => ({})),
          reload,
        },
        tabs,
        storage: {
          local: {
            get: async (key: string) => ({ [key]: local[key] }),
            set: async (values: Record<string, unknown>) => { Object.assign(local, values); },
            remove: async (key: string) => { delete local[key]; },
          },
          session: {
            get: async (key: string) => ({ [key]: session[key] }),
            set: async (values: Record<string, unknown>) => { Object.assign(session, values); },
            remove: async (key: string) => { delete session[key]; },
          },
        },
      },
      MineBuildIdentity: ownBuild === null ? undefined : { buildId: ownBuild, commit: "c" },
      fetch,
      console: { warn: vi.fn() },
      crypto: { randomUUID: () => checkId },
      setTimeout, clearTimeout,
    });
    runInContext(extensionBuild, context);
    runInContext(values, context);
    runInContext(transport, context);
    const send = (action: string): Promise<NativeResponse> =>
      runInContext(`sendNativeMessage({action:${JSON.stringify(action)}})`, context);
    const closed = (): Promise<void> => runInContext("reloadIfUpdated()", context);
    // The worker's own trackBrowserWrite; the script's value comes back untyped.
    const trackBrowserWrite: (work: () => Promise<unknown>) => Promise<unknown> = runInContext("trackBrowserWrite", context);
    const browserWrite = (work: () => Promise<unknown>): Promise<unknown> => trackBrowserWrite(work);
    return { send, closed, browserWrite, respond: (message: NativeResponse) => respond(message), reload, local, session, fetch,
      carryKeptClips, tellOpeningsHeldByClipper };
  }

  async function statusFrom(host: ReturnType<typeof updatableTransport>, installed: string) {
    const status = host.send("get_status");
    host.respond({ _messageId: 1, ok: true, connected: true, features: [], extension_build_id: installed });
    await status;
    await vi.waitFor(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  it("reloads once the clipper closes when a newer build is installed", async () => {
    const host = updatableTransport("old-build");
    await statusFrom(host, "new-build");
    expect(host.reload).not.toHaveBeenCalled();
    await host.closed();
    expect(host.reload).toHaveBeenCalledOnce();
    expect(host.local.mineReloadedFor).toBe("new-build");
    // The clips kept for tabs cross the reload (SPEC_CLIPPER.md, К4, «Значок после обновления»).
    expect(host.carryKeptClips).toHaveBeenCalledOnce();
  });

  it("compares the build written into the worker, not the copy on disk the update replaced", async () => {
    // After the files were replaced a file read answers the new build; the
    // worker still runs the old code and must reload into the new one.
    const host = updatableTransport("old-build", {}, {}, "new-build");
    await statusFrom(host, "new-build");
    expect(host.session.mineReloadPending).toBe("new-build");
    await host.closed();
    expect(host.reload).toHaveBeenCalledOnce();
    expect(host.fetch).not.toHaveBeenCalled();
  });

  it("keeps a worker whose code carries no build", async () => {
    const host = updatableTransport(null, {}, {}, "old-build");
    await statusFrom(host, "new-build");
    await host.closed();
    expect(host.session.mineReloadPending).toBeUndefined();
    expect(host.reload).not.toHaveBeenCalled();
  });

  it("does nothing when the running build is the installed one", async () => {
    const host = updatableTransport("same-build");
    await statusFrom(host, "same-build");
    await host.closed();
    expect(host.reload).not.toHaveBeenCalled();
  });

  it("never reloads twice for the same installed build", async () => {
    const host = updatableTransport("old-build", { mineReloadedFor: "new-build" });
    await statusFrom(host, "new-build");
    await host.closed();
    expect(host.reload).not.toHaveBeenCalled();
  });

  it("waits for a save that is still in flight", async () => {
    const host = updatableTransport("old-build");
    await statusFrom(host, "new-build");
    void host.send("save_element");
    await host.closed();
    expect(host.reload).not.toHaveBeenCalled();
    expect(host.session.mineReloadPending).toBe("new-build");
  });

  it("keeps a clipper open in another tab", async () => {
    const host = updatableTransport("old-build", {}, { overlays: [false, true] });
    await statusFrom(host, "new-build");
    await host.closed();
    expect(host.reload).not.toHaveBeenCalled();
    expect(host.session.mineReloadPending).toBe("new-build");
    // The openings waiting for this reload hear why (19.10.2026).
    expect(host.tellOpeningsHeldByClipper).toHaveBeenCalledOnce();
  });

  it("keeps the clipper window or the folder setup page open", async () => {
    const host = updatableTransport("old-build", {}, { pages: 1 });
    await statusFrom(host, "new-build");
    await host.closed();
    expect(host.reload).not.toHaveBeenCalled();
  });

  it("waits for a save into the browser folder and reloads after it", async () => {
    vi.useFakeTimers();
    try {
      const host = updatableTransport("old-build");
      const status = host.send("get_status");
      host.respond({ _messageId: 1, ok: true, connected: true, features: [], extension_build_id: "new-build" });
      await status;
      await vi.waitFor(() => expect(host.session.mineReloadPending).toBe("new-build"));
      let finish: (value: unknown) => void = () => undefined;
      const save = host.browserWrite(() => new Promise((resolve) => { finish = resolve; }));
      await Promise.resolve();
      await host.closed();
      expect(host.reload).not.toHaveBeenCalled();
      finish({ ok: true });
      await save;
      await vi.advanceTimersByTimeAsync(1000);
      await vi.waitFor(() => expect(host.reload).toHaveBeenCalledOnce());
    } finally {
      vi.useRealTimers();
    }
  });
});

// The connection to the helper breaks under a request, and the reload into an
// update waits for the clipper (SPEC_CLIPPER.md, К4, «Связь с помощником после
// его обновления», 25.11.2026).
describe("a broken connection and a held update recover by themselves (К4, 25.11.2026)", () => {
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });
  // The Save of save protocol 2 (SPEC_ELEMENT_NAMING.md, ЭН5.3).
  const SAVE_ACTION = "save_element";

  interface FakeHelper {
    respond: (message: NativeResponse) => void;
    /** The helper process ends: the browser closes the port with `reason`. */
    end: (reason?: string) => void;
    postMessage: Mock<(message: NativeResponse) => void>;
    disconnect: Mock<() => void>;
  }

  function brokenTransport(setup: { ownBuild?: string; overlays?: boolean[]; pages?: number } = {}) {
    const helpers: FakeHelper[] = [];
    const local: Record<string, unknown> = {};
    const session: Record<string, unknown> = {};
    // Changed by a test: an overlay closes, a window goes.
    const open = { overlays: setup.overlays ?? [], pages: setup.pages ?? 0 };
    const reload = vi.fn();
    const runtime = {
      lastError: undefined as { message: string } | undefined,
      connectNative: vi.fn(() => {
        let onMessage: (message: NativeResponse) => void = () => undefined;
        let onDisconnect: () => void = () => undefined;
        const helper: FakeHelper = {
          respond: (message) => onMessage(message),
          end: (reason = "Native host has exited.") => {
            runtime.lastError = { message: reason };
            onDisconnect();
            runtime.lastError = undefined;
          },
          postMessage: vi.fn<(message: NativeResponse) => void>(),
          disconnect: vi.fn<() => void>(),
        };
        helpers.push(helper);
        return {
          onMessage: { addListener: (listener: typeof onMessage) => { onMessage = listener; } },
          onDisconnect: { addListener: (listener: typeof onDisconnect) => { onDisconnect = listener; } },
          postMessage: helper.postMessage,
          disconnect: helper.disconnect,
        };
      }),
      getURL: (path: string) => `chrome-extension://id/${path}`,
      getContexts: async () => Array.from({ length: open.pages }, () => ({})),
      reload,
    };
    const area = (store: Record<string, unknown>) => ({
      get: async (key: string) => ({ [key]: structuredClone(store[key]) }),
      set: async (values: Record<string, unknown>) => { Object.assign(store, structuredClone(values)); },
      remove: async (key: string) => { delete store[key]; },
    });
    const context = createContext({
      MineLegacyNames: globalThis.MineLegacyNames,
      carryKeptClips: async () => undefined,
      tellOpeningsHeldByClipper: async () => undefined,
      dropCarriedClips: async () => undefined,
      HOST_NAME: "test.mine",
      chrome: {
        runtime,
        tabs: {
          query: async () => open.overlays.map((_, id) => ({ id })),
          sendMessage: async (id: number) => ({ open: open.overlays[id] }),
        },
        storage: { local: area(local), session: area(session) },
      },
      MineBuildIdentity: { buildId: setup.ownBuild ?? "old-build", commit: "c" },
      fetch: async () => ({ ok: true, json: async () => ({ buildId: setup.ownBuild ?? "old-build", commit: "c" }) }),
      console: { warn: vi.fn() },
      crypto: { randomUUID: () => checkId },
      setTimeout, clearTimeout,
    });
    runInContext(extensionBuild, context);
    runInContext(values, context);
    runInContext(transport, context);
    const send = (message: NativeResponse): Promise<NativeResponse> =>
      runInContext(`sendNativeMessage(${JSON.stringify(message)})`, context);
    const helper = (index: number) => present(helpers[index], `helper ${index}`);
    const requests = (index: number) => helper(index).postMessage.mock.calls.map(([message]) => message);
    const journal = () => (Array.isArray(local.mineConnectionJournal) ? local.mineConnectionJournal : []) as NativeResponse[];
    const closed = (): Promise<void> => runInContext("reloadIfUpdated()", context);
    return { send, helper, helpers, requests, journal, closed, local, session, open, reload, runtime };
  }

  it("sends every request waiting on a helper that ended once more to a new one", async () => {
    const host = brokenTransport();
    const status = host.send({ action: "get_status" });
    const save = host.send({ action: SAVE_ACTION, operation_id: "op-1" });
    host.helper(0).end();
    expect(host.runtime.connectNative).toHaveBeenCalledTimes(2);
    const again = host.requests(1);
    expect(again.map((message) => [message.action, message.operation_id])).toEqual([["get_status", undefined], [SAVE_ACTION, "op-1"]]);
    host.helper(1).respond({ _messageId: again[0]?._messageId, ok: true, connected: true, features: [] });
    // The new helper answers the Save from its operation journal: one receipt.
    host.helper(1).respond({ _messageId: again[1]?._messageId, ok: true, outcome: "committed", slug: "Saved" });
    await expect(status).resolves.toMatchObject({ ok: true, connected: true });
    await expect(save).resolves.toMatchObject({ outcome: "committed", slug: "Saved" });
    await vi.waitFor(() => expect(host.journal().map((entry) => [entry.event, entry.action])).toEqual([
      ["connect", undefined], ["disconnect", undefined], ["retry", "get_status"], ["retry", SAVE_ACTION],
      ["retry_result", "get_status"], ["retry_result", SAVE_ACTION],
    ]));
    // The second connect repeats the first among the last entries: one entry, counted.
    expect(host.journal()[0]?.count).toBe(2);
    expect(host.journal()[1]).toMatchObject({ event: "disconnect", reason: "Native host has exited.", build: "old-build" });
    expect(host.journal()[2]).toMatchObject({ code: "native_disconnected" });
    expect(host.journal().slice(4).map((entry) => entry.ok)).toEqual([true, true]);
  });

  it("drops a port that cannot carry a request and sends it on a new one", async () => {
    const host = brokenTransport();
    const first = host.send({ action: "get_status" });
    host.helper(0).respond({ _messageId: 1, ok: true, connected: true, features: [] });
    await first;
    host.helper(0).postMessage.mockImplementation(() => { throw new Error("Attempting to use a disconnected port object"); });
    const status = host.send({ action: "list_channels" });
    expect(host.runtime.connectNative).toHaveBeenCalledTimes(2);
    expect(host.helper(0).disconnect).toHaveBeenCalledOnce();
    const [resent] = host.requests(1);
    expect(resent?.action).toBe("list_channels");
    host.helper(1).respond({ _messageId: resent?._messageId, ok: true, channels: [] });
    await expect(status).resolves.toMatchObject({ ok: true, channels: [] });
    // The next request keeps the new connection.
    void host.send({ action: "get_status" });
    expect(host.runtime.connectNative).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(host.journal().some((entry) => entry.event === "send_failed" && entry.action === "list_channels")).toBe(true));
  });

  it("says the helper is not connected only when the resend fails too, and tries no more", async () => {
    const host = brokenTransport();
    const status = host.send({ action: "get_status" });
    host.helper(0).end("Specified native messaging host not found.");
    host.helper(1).end("Specified native messaging host not found.");
    await expect(status).resolves.toMatchObject({ ok: false, code: "native_disconnected", error: "Specified native messaging host not found." });
    expect(host.runtime.connectNative).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(host.journal().at(-1)).toMatchObject({ event: "retry_result", ok: false, code: "native_disconnected" }));
  });

  it("lets a replaced port that closes late touch neither the new connection nor its requests", async () => {
    const host = brokenTransport();
    const status = host.send({ action: "get_status" });
    host.helper(0).respond({ _messageId: 1, ok: false, code: "host_replaced", outcome: "not_committed" });
    const [resent] = host.requests(1);
    // The old process ends after its answer; the browser reports it late.
    host.helper(0).end();
    host.helper(1).respond({ _messageId: resent?._messageId, ok: true, connected: true, features: [] });
    await expect(status).resolves.toMatchObject({ ok: true, connected: true });
    void host.send({ action: "list_channels" });
    expect(host.runtime.connectNative).toHaveBeenCalledTimes(2);
    expect(host.requests(1).map((message) => message.action)).toEqual(["get_status", "list_channels"]);
  });

  it("does not resend a check bound to the connection that broke", async () => {
    const host = brokenTransport();
    const status = host.send({ action: "get_status" });
    host.helper(0).respond({ _messageId: 1, ok: true, connected: true, features: ["connection_check_v1"] });
    await status;
    expect(host.requests(0).map((message) => message.action)).toEqual(["get_status", "confirm_connection_check"]);
    host.helper(0).end();
    expect(host.runtime.connectNative).toHaveBeenCalledOnce();
  });

  it("keeps the last 50 events, without a page, an address or a path", async () => {
    const host = brokenTransport();
    for (let index = 0; index < 60; index += 1) {
      const reply = host.send({ action: `action_${index}`, url: "https://private.example/page" });
      host.helper(index).end(index === 0 ? "Failed at /Users/someone/Library/helper" : undefined);
      // The resend of each request goes to the next helper, which answers.
      const [resent] = host.requests(index + 1);
      host.helper(index + 1).respond({ _messageId: resent?._messageId, ok: true });
      await reply;
    }
    await vi.waitFor(() => expect(host.journal()).toHaveLength(50));
    const text = JSON.stringify(host.local.mineConnectionJournal);
    expect(text).not.toContain("private.example");
    expect(text).not.toContain("/Users/");
    for (const entry of host.journal()) {
      expect(Object.keys(entry).every((key) => ["at", "event", "build", "action", "code", "reason", "installed", "ok", "count"].includes(key))).toBe(true);
      expect(Number.isNaN(Date.parse(String(entry.at)))).toBe(false);
    }
    expect(host.journal().at(-1)).toMatchObject({ event: "retry_result", action: "action_59", ok: true });
  });

  async function pendingUpdate(host: ReturnType<typeof brokenTransport>) {
    const status = host.send({ action: "get_status" });
    host.helper(0).respond({ _messageId: 1, ok: true, connected: true, features: [], extension_build_id: "new-build" });
    await status;
    await vi.advanceTimersByTimeAsync(0);
    expect(host.session.mineReloadPending).toBe("new-build");
  }

  it("of two open clippers, closing one keeps the update and closing the other applies it", async () => {
    vi.useFakeTimers();
    const host = brokenTransport({ overlays: [true, true] });
    await pendingUpdate(host);
    host.open.overlays[0] = false;
    await host.closed();
    expect(host.reload).not.toHaveBeenCalled();
    host.open.overlays[1] = false;
    await host.closed();
    expect(host.reload).toHaveBeenCalledOnce();
    expect(host.journal().map((entry) => entry.event)).toEqual(["connect", "reload_pending", "reload_held", "reload"]);
    expect(host.journal().at(-1)).toMatchObject({ event: "reload", installed: "new-build", build: "old-build" });
  });

  it("applies the update once a clipper that went without a word is gone", async () => {
    vi.useFakeTimers();
    const host = brokenTransport({ pages: 1 });
    await pendingUpdate(host);
    await host.closed();
    expect(host.reload).not.toHaveBeenCalled();
    // The clipper window went, but the worker heard no close.
    host.open.pages = 0;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(host.reload).toHaveBeenCalledOnce();
  });

  it("applies the update after a Save whose connection broke when the clipper closed", async () => {
    vi.useFakeTimers();
    const host = brokenTransport();
    await pendingUpdate(host);
    const save = host.send({ action: SAVE_ACTION, operation_id: "op-2" });
    await host.closed();
    expect(host.reload).not.toHaveBeenCalled();
    host.helper(0).end();
    await vi.advanceTimersByTimeAsync(5_000);
    // The resend still waits for its answer: the update waits with it.
    expect(host.reload).not.toHaveBeenCalled();
    const [resent] = host.requests(1);
    host.helper(1).respond({ _messageId: resent?._messageId, ok: true, outcome: "committed" });
    await expect(save).resolves.toMatchObject({ outcome: "committed" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(host.reload).toHaveBeenCalledOnce();
  });

  it("applies the update after a Save that ended without an answer", async () => {
    vi.useFakeTimers();
    const host = brokenTransport();
    await pendingUpdate(host);
    const save = host.send({ action: SAVE_ACTION, operation_id: "op-3" });
    await host.closed();
    host.helper(0).end();
    host.helper(1).end();
    await expect(save).resolves.toMatchObject({ code: "native_disconnected", outcome: "unknown" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(host.reload).toHaveBeenCalledOnce();
  });

  it("forgets a pending reload into the build it runs", async () => {
    const host = brokenTransport({ ownBuild: "new-build" });
    host.session.mineReloadPending = "new-build";
    await host.closed();
    expect(host.reload).not.toHaveBeenCalled();
    expect(host.session.mineReloadPending).toBeUndefined();
  });
});
