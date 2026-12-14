// The dev server's side of the frame cost in the debug copy
// (SPEC_GLASS_ROW.md, СР19; the page's side is
// src/dev/frameCostProbe.ts). The plugin works only in the dev server that
// `cargo tauri dev` starts for a debug build (`TAURI_ENV_DEBUG`), and only
// for `vite serve`: the build for production and the browser checks' own
// Vite never load it, and a page whose greeting is not answered measures
// nothing.
//
// For each action a page measures, the plugin reads the GPU time the
// window server, the debug app and WebKit's GPU processes have spent, at
// the action's start and at its end, and writes one line to its output:
// `[frame-cost] {json}`. Under `bun run dev:side` that output is the copy's
// journal. `scripts/frame-cost-report.mjs` reads the lines back.
//
// The GPU time comes from the I/O Kit registry, which any user may read:
// each Metal client of the GPU carries the process that made it and its
// accumulated GPU time in nanoseconds (`ioreg -c AGXDeviceUserClient`, the
// key `accumulatedGPUTime`). One `ioreg` run takes about 14 ms of its own
// process, two per action, none while nothing is measured.
import { execFile } from "node:child_process";
import path from "node:path";

export const FRAME_COST_LINE = "[frame-cost]";
const EVENT = "mine:frame-cost";
/** A record whose end never came is dropped after this long. */
const FORGET_MS = 10_000;

/** Every Metal client of the GPU in `ioreg -r -c AGXDeviceUserClient -w0`
 *  output: the process that made it and its GPU time, ns. */
export function gpuClients(text) {
  const clients = [];
  for (const entry of text.split("+-o AGXDeviceUserClient").slice(1)) {
    const creator = /"IOUserClientCreator" = "pid (\d+), ([^"]*)"/.exec(entry);
    if (!creator) continue;
    let ns = 0;
    for (const match of entry.matchAll(/"accumulatedGPUTime"=(\d+)/g)) ns += Number(match[1]);
    clients.push({ pid: Number(creator[1]), name: creator[2], ns });
  }
  return clients;
}

/** The GPU time of the three parties, ns: the window server, the app's own
 *  process `appPid` and WebKit's GPU processes. The registry shortens a
 *  process's name to 16 characters, so WebKit's GPU process is
 *  `com.apple.WebKit`; the WebKit GPU processes of other apps count too and
 *  stand still while they draw nothing. */
export function gpuParties(clients, appPid) {
  const parties = { windowServerNs: 0, appNs: 0, webkitGpuNs: 0 };
  for (const client of clients) {
    if (client.name === "WindowServer") parties.windowServerNs += client.ns;
    else if (appPid !== null && client.pid === appPid) parties.appNs += client.ns;
    else if (client.name === "com.apple.WebKit") parties.webkitGpuNs += client.ns;
  }
  return parties;
}

/** The GPU time spent between two readings, ms. */
export function gpuSpent(from, to) {
  const ms = (key) => Math.round(Math.max(0, to[key] - from[key]) / 10_000) / 100;
  return { windowServerMs: ms("windowServerNs"), appMs: ms("appNs"), webkitGpuMs: ms("webkitGpuNs") };
}

function run(command, args) {
  return new Promise((resolve) => {
    execFile(command, args, { maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => resolve(error ? "" : stdout));
  });
}

/** The debug app's process: the newest `target/debug/mine` of this checkout. */
async function findAppPid(root) {
  const binary = path.join(process.env.CARGO_TARGET_DIR ?? path.join(root, "target"), "debug", "mine");
  const out = await run("pgrep", ["-n", "-f", binary]);
  const pid = Number.parseInt(out.trim(), 10);
  return Number.isFinite(pid) ? pid : null;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The Vite plugin. `enabled` defaults to a debug build under Tauri on a Mac. */
export function frameCostPlugin({
  enabled = process.env.TAURI_ENV_DEBUG === "true" && process.platform === "darwin",
} = {}) {
  return {
    name: "mine-frame-cost",
    apply: "serve",
    configureServer(server) {
      if (!enabled) return;
      const root = server.config.root;
      let appPid = null;
      const open = new Map();
      let lastEnd = null;

      const read = async () => {
        if (appPid === null || !alive(appPid)) appPid = await findAppPid(root);
        const text = await run("ioreg", ["-r", "-c", "AGXDeviceUserClient", "-w0"]);
        return { at: performance.now(), parties: gpuParties(gpuClients(text), appPid) };
      };

      server.ws.on(`${EVENT}:hello`, (data, client) => {
        client.send(`${EVENT}:on`, {});
        // A page that measures says so once per load: the journal shows the
        // probe is there before any action.
        console.log(`[frame-cost:on] page=${typeof data?.page === "string" ? data.page : "unknown"}`);
      });
      server.ws.on(`${EVENT}:begin`, (data) => {
        const id = data?.id;
        if (typeof id !== "string") return;
        const reading = read();
        open.set(id, reading);
        setTimeout(() => open.delete(id), FORGET_MS).unref();
      });
      server.ws.on(`${EVENT}:drop`, (data) => {
        open.delete(data?.id);
      });
      server.ws.on(`${EVENT}:end`, async (data) => {
        const id = data?.id;
        const started = open.get(id);
        open.delete(id);
        if (!started || typeof data?.record !== "object") return;
        const [from, to] = await Promise.all([started, read()]);
        const spanMs = Math.round(to.at - from.at);
        // Between the last action's end and this one's start nothing was
        // measured: what the window server spent there is the screen's own
        // load, the noise this record stands in.
        const between = lastEnd && from.at > lastEnd.at
          ? { ...gpuSpent(lastEnd.parties, from.parties), spanMs: Math.round(from.at - lastEnd.at) }
          : null;
        lastEnd = to;
        const line = {
          at: new Date().toISOString(),
          ...data.record,
          gpu: { ...gpuSpent(from.parties, to.parties), spanMs },
          between,
        };
        console.log(`${FRAME_COST_LINE} ${JSON.stringify(line)}`);
      });
    },
  };
}
