// The frame cost of the debug copy (SPEC_GLASS_ROW.md, СР19): the dev server reads the GPU time of the three
// parties from the registry, works only under a debug build, and the
// report sets the looks side by side.
import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { createRunHub, frameCostPlugin, gpuClients, gpuParties, gpuSpent } from "./frame-cost-dev-server.mjs";
import { lines, summary } from "./frame-cost-run.mjs";
import { FEWEST, compare, parseRecords, quartiles, report } from "./frame-cost-report.mjs";

const REGISTRY = `+-o AGXAccelerator  <class AGXAccelerator>
  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x1>
    {
      "AppUsage" = ({"API"="Metal","lastSubmittedTime"=1,"accumulatedGPUTime"=9000000},{"API"="Metal","lastSubmittedTime"=0,"accumulatedGPUTime"=1000000})
      "IOUserClientCreator" = "pid 424, WindowServer"
    }
  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x2>
    {
      "AppUsage" = ()
      "IOUserClientCreator" = "pid 424, WindowServer"
    }
  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x3>
    {
      "AppUsage" = ({"API"="Metal","lastSubmittedTime"=1,"accumulatedGPUTime"=2000000})
      "IOUserClientCreator" = "pid 500, com.apple.WebKit"
    }
  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x4>
    {
      "AppUsage" = ({"API"="Metal","lastSubmittedTime"=1,"accumulatedGPUTime"=3000000})
      "IOUserClientCreator" = "pid 77, mine"
    }
  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x5>
    {
      "AppUsage" = ({"API"="Metal","lastSubmittedTime"=1,"accumulatedGPUTime"=5000000})
      "IOUserClientCreator" = "pid 88, Other"
    }
`;

test("the registry gives each party's GPU time, other apps aside", () => {
  const clients = gpuClients(REGISTRY);
  assert.equal(clients.length, 5);
  assert.deepEqual(gpuParties(clients, 77), { windowServerNs: 10_000_000, appNs: 3_000_000, webkitGpuNs: 2_000_000 });
  assert.deepEqual(gpuParties(clients, null), { windowServerNs: 10_000_000, appNs: 0, webkitGpuNs: 2_000_000 });
});

test("the time spent is the difference of two readings in ms", () => {
  const from = { windowServerNs: 1_000_000, appNs: 0, webkitGpuNs: 500_000 };
  const to = { windowServerNs: 3_500_000, appNs: 0, webkitGpuNs: 400_000 };
  assert.deepEqual(gpuSpent(from, to), { windowServerMs: 2.5, appMs: 0, webkitGpuMs: 0 });
});

test("the plugin answers no page outside a debug build under Tauri", () => {
  const plugin = frameCostPlugin({ enabled: false });
  assert.equal(plugin.apply, "serve");
  const heard = [];
  const server = { config: { root: "/" }, ws: { on: (event) => heard.push(event) }, middlewares: { use: () => heard.push("run endpoint") } };
  plugin.configureServer(server);
  assert.deepEqual(heard, []);
  const on = frameCostPlugin({ enabled: true });
  on.configureServer(server);
  assert.deepEqual(heard, [
    "mine:frame-cost:hello",
    "mine:frame-cost:run-answer",
    "mine:frame-cost:run-progress",
    "mine:frame-cost:run-done",
    "run endpoint",
    "mine:frame-cost:begin",
    "mine:frame-cost:drop",
    "mine:frame-cost:end",
  ]);
});

const line = (over) => `12:00:00 PM [frame-cost] ${JSON.stringify({
  at: "2026-12-14T10:00:00.000Z",
  page: "tab",
  action: "feed-scroll",
  look: "solid",
  frames: 60,
  meanMs: 16.7,
  maxMs: 20,
  longFrames: 0,
  nominalMs: 16.6,
  durationMs: 1000,
  gpu: { windowServerMs: 50, appMs: 0, webkitGpuMs: 10, spanMs: 1000 },
  between: { windowServerMs: 30, appMs: 0, webkitGpuMs: 0, spanMs: 2000 },
  ...over,
})}`;

test("the journal's records are read past the other lines and by time", () => {
  const text = ["[2026-12-14][01:00:00][mine_lib][INFO] feed read", line({}), "[frame-cost] {broken", line({ at: "2026-12-14T11:00:00.000Z" })].join("\n");
  assert.equal(parseRecords(text).length, 2);
  assert.equal(parseRecords(text, "2026-12-14T10:30:00.000Z").length, 1);
});

test("the looks of each action stand side by side, with the noise between actions", () => {
  const records = parseRecords([
    ...Array.from({ length: FEWEST }, () => line({})),
    ...Array.from({ length: FEWEST }, () => line({ look: "glass", meanMs: 17.5, longFrames: 3, gpu: { windowServerMs: 80, appMs: 0, webkitGpuMs: 10, spanMs: 1000 } })),
    line({ action: "menu-open", look: "glass" }),
  ].join("\n"));
  const [feed, menu] = compare(records);
  assert.equal(feed.action, "feed-scroll");
  assert.equal(feed.solid.count, FEWEST);
  assert.equal(feed.glass.meanMs.median, 17.5);
  assert.equal(feed.glass.windowServer.median, 80);
  assert.equal(feed.glass.longShare, 3 / 60);
  assert.equal(menu.solid.count, 0);
  const text = report(records);
  // The column is as wide as the longest action's name.
  assert.match(text, /Прокрутка ленты +\| стекло/);
  assert.match(text, /Открытие меню в окне меню: записей меньше/);
  assert.match(text, /Между действиями WindowServer тратил 15\.0/);
});

test("quartiles of nothing are none", () => {
  assert.equal(quartiles([]), null);
  assert.deepEqual(quartiles([1, 2, 3, 4, 5]), { low: 2, median: 3, high: 4 });
});

/** A client of the dev server's socket: what it was sent, and its socket. */
function fakeClient(answer) {
  const socket = new EventEmitter();
  socket.readyState = 1;
  const client = {
    socket,
    sent: [],
    send(event, data) {
      this.sent.push({ event, data });
      if (event === "mine:frame-cost:run-ask") answer?.(data);
    },
  };
  return client;
}

function hubUnderTest() {
  const pages = new Map();
  const journal = [];
  const hub = createRunHub({ pages, log: (line) => journal.push(line), askMs: 100, longestMs: 60_000, graceMs: 100 });
  const answer = { written: [], ended: false };
  const target = { write: (line) => answer.written.push(line), end: () => { answer.ended = true; } };
  return { pages, journal, hub, answer, target };
}

test("a run with no page of the copy is refused in the answer and the journal", async () => {
  const { hub, answer, target, journal } = hubUnderTest();
  await hub.start(target);
  assert.equal(answer.written[0].type, "refused");
  assert.equal(answer.ended, true);
  assert.match(journal[0], /\[frame-cost:run\] .*"refused"/);
});

test("a run goes to the page that can run, carries its records and ends with the page's summary", async () => {
  const { hub, pages, answer, target, journal } = hubUnderTest();
  const hidden = fakeClient((data) => hub.answer({ runId: data.runId, ready: false, reasons: ["скрыта"] }, hidden));
  const shown = fakeClient((data) => hub.answer({ runId: data.runId, ready: true, reasons: [], meta: { theme: "dark" } }, shown));
  const menus = fakeClient();
  pages.set(hidden, "tab").set(shown, "tab").set(menus, "menu-window");
  const runId = await hub.start(target);
  assert.ok(runId);
  assert.deepEqual(answer.written[0], { type: "start", runId, meta: { theme: "dark" } });
  assert.equal(shown.sent.at(-1).event, "mine:frame-cost:run-go");
  assert.equal(hidden.sent.some((message) => message.event === "mine:frame-cost:run-go"), false);
  assert.equal(menus.sent.length, 0);

  const record = { action: "menu-open", look: "glass" };
  assert.equal(hub.record(record), runId);
  assert.equal(record.run, runId);
  hub.progress({ runId, line: "круг 1" });
  hub.done({ runId, ok: true, error: null, excluded: [], restored: [], material: "solid", seconds: 120 });
  assert.deepEqual(answer.written.map((line) => line.type), ["start", "record", "progress", "done"]);
  assert.equal(answer.written.at(-1).ok, true);
  assert.equal(answer.ended, true);
  assert.equal(hub.running, false);
  assert.equal(hub.record({}), null);
  assert.match(journal.at(-1), /"type":"done"/);
});

test("no page that can run: the refusal names each page's reasons", async () => {
  const { hub, pages, answer, target } = hubUnderTest();
  const hidden = fakeClient((data) => hub.answer({ runId: data.runId, ready: false, reasons: ["окно скрыто"] }, hidden));
  pages.set(hidden, "tab");
  assert.equal(await hub.start(target), null);
  assert.deepEqual(answer.written, [{ type: "refused", reasons: ["окно скрыто"] }]);
});

test("the page going away or the command stopping ends the run as failed", async () => {
  const { hub, pages, answer, target } = hubUnderTest();
  const shown = fakeClient((data) => hub.answer({ runId: data.runId, ready: true, reasons: [] }, shown));
  pages.set(shown, "tab");
  await hub.start(target);
  hub.abandon();
  assert.equal(shown.sent.at(-1).event, "mine:frame-cost:run-abort");
  shown.socket.emit("close");
  assert.equal(answer.written.at(-1).type, "done");
  assert.equal(answer.written.at(-1).ok, false);
  assert.equal(hub.running, false);
});

test("the command reads the dev server's lines across chunks and sums the run up", async () => {
  const encoder = new TextEncoder();
  async function* body() {
    yield encoder.encode('{"type":"start"}\n{"type":"pro');
    yield encoder.encode('gress","line":"x"}\n');
  }
  const read = [];
  for await (const line of lines(body())) read.push(line.type);
  assert.deepEqual(read, ["start", "progress"]);

  const done = { ok: true, excluded: [{ action: "element-window-open", reason: "вид элемента «Полная страница»" }], restored: [], material: "glass", seconds: 130 };
  const { text, code } = summary(done, []);
  assert.equal(code, 0);
  assert.match(text, /Открытие окна элемента: вид элемента/);
  assert.match(text, /Копия возвращена как была: вид «стекло»/);
  assert.match(text, /DevToolsSecurity -enable/);
  assert.equal(summary({ ...done, ok: false, restored: ["лента: прокрутка 0 вместо 140"] }, []).code, 1);
});
