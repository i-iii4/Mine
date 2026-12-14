// The frame cost of the debug copy (SPEC_GLASS_ROW.md, СР19): the dev server reads the GPU time of the three
// parties from the registry, works only under a debug build, and the
// report sets the looks side by side.
import assert from "node:assert/strict";
import test from "node:test";
import { frameCostPlugin, gpuClients, gpuParties, gpuSpent } from "./frame-cost-dev-server.mjs";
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
  plugin.configureServer({ config: { root: "/" }, ws: { on: (event) => heard.push(event) } });
  assert.deepEqual(heard, []);
  const on = frameCostPlugin({ enabled: true });
  on.configureServer({ config: { root: "/" }, ws: { on: (event) => heard.push(event) } });
  assert.deepEqual(heard, ["mine:frame-cost:hello", "mine:frame-cost:begin", "mine:frame-cost:drop", "mine:frame-cost:end"]);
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
  assert.match(text, /Прокрутка ленты \| стекло/);
  assert.match(text, /Открытие меню: записей меньше/);
  assert.match(text, /Между действиями WindowServer тратил 15\.0/);
});

test("quartiles of nothing are none", () => {
  assert.equal(quartiles([]), null);
  assert.deepEqual(quartiles([1, 2, 3, 4, 5]), { low: 2, median: 3, high: 4 });
});
