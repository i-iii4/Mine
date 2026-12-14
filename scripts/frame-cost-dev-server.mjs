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
//
// The run at a command (`bun run frame-cost:run`, scripts/frame-cost-run.mjs)
// comes through `POST /__frame-cost/run`: the plugin asks the open tab pages
// which one can run, starts the run on the one on screen and streams the
// run's progress and records back as lines of JSON until the page says it is
// done. The run itself is the page's (src/dev/frameCostRun.ts).
import { execFile } from "node:child_process";
import path from "node:path";

export const FRAME_COST_LINE = "[frame-cost]";
const EVENT = "mine:frame-cost";
/** A record whose end never came is dropped after this long. */
const FORGET_MS = 10_000;
/** How long the pages have to say whether they can run. */
const ASK_MS = 1500;
/** The longest a run may take before it is stopped. */
const RUN_LONGEST_MS = 8 * 60_000;
/** After a stop, how long the page has to give everything back. */
const STOP_GRACE_MS = 30_000;
export const RUN_PATH = "/__frame-cost/run";
export const RUN_HEADER = "x-mine-frame-cost";
export const RUN_LINE = "[frame-cost:run]";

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

/**
 * The runs at a command. `pages` maps a client of the dev server's socket to
 * the page that greeted from it; `log` writes a line to the journal. One run
 * at a time.
 */
export function createRunHub({ pages, log, askMs = ASK_MS, longestMs = RUN_LONGEST_MS, graceMs = STOP_GRACE_MS }) {
  let current = null;
  let counter = 0;
  const answers = new Map();

  const finish = (summary) => {
    const run = current;
    if (!run) return;
    current = null;
    clearTimeout(run.longest);
    clearTimeout(run.grace);
    run.offClose();
    const line = { type: "done", runId: run.runId, records: run.records.length, ...summary };
    log(`${RUN_LINE} ${JSON.stringify({ ...line, at: new Date().toISOString() })}`);
    run.write(line);
    run.end();
  };

  const stop = (reason) => {
    const run = current;
    if (!run || run.stopping) return;
    run.stopping = reason;
    run.client.send(`${EVENT}:run-abort`, { runId: run.runId });
    run.grace = setTimeout(() => finish({ ok: false, error: `${reason}; страница не ответила, что вернула всё на место`, excluded: [], refused: [], restored: ["неизвестно"] }), graceMs);
    run.grace.unref?.();
  };

  return {
    get running() {
      return current !== null;
    },
    /** Starts a run; `write` gets each line, `end` closes the answer. */
    async start({ write, end }) {
      const refuse = (reasons) => {
        log(`${RUN_LINE} ${JSON.stringify({ type: "refused", reasons, at: new Date().toISOString() })}`);
        write({ type: "refused", reasons });
        end();
      };
      if (current) {
        refuse(["прогон уже идёт"]);
        return null;
      }
      counter += 1;
      const runId = `run-${Date.now().toString(36)}-${counter}`;
      const tabs = [...pages].filter(([client, page]) => page === "tab" && client.socket?.readyState !== 3).map(([client]) => client);
      if (tabs.length === 0) {
        refuse(["нет страницы отладочной копии: запустите `bun run dev:side` и дождитесь ленты"]);
        return null;
      }
      const heard = [];
      answers.set(runId, heard);
      for (const client of tabs) client.send(`${EVENT}:run-ask`, { runId });
      const until = Date.now() + askMs;
      while (Date.now() < until && heard.length < tabs.length && !heard.some((answer) => answer.ready)) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      answers.delete(runId);
      const chosen = heard.find((answer) => answer.ready);
      if (!chosen) {
        const reasons = [...new Set(heard.flatMap((answer) => answer.reasons))];
        refuse(reasons.length > 0 ? reasons : ["страница отладочной копии не ответила: она скрыта или занята"]);
        return null;
      }
      if (current) {
        refuse(["прогон уже идёт"]);
        return null;
      }
      const onClose = (code) => finish({ ok: false, error: `страница отладочной копии закрылась или перезагрузилась посреди прогона (код ${code ?? "нет"}); вид возвращается при её загрузке`, excluded: [], refused: [], restored: ["окна и прокрутка не возвращены: страница загрузилась заново"] });
      chosen.client.socket?.on?.("close", onClose);
      current = {
        runId,
        client: chosen.client,
        records: [],
        write,
        end,
        stopping: null,
        grace: null,
        offClose: () => chosen.client.socket?.off?.("close", onClose),
        longest: setTimeout(() => stop(`прогон дольше ${Math.round(longestMs / 60_000)} мин`), longestMs),
      };
      current.longest.unref?.();
      log(`${RUN_LINE} ${JSON.stringify({ type: "start", runId, meta: chosen.meta, at: new Date().toISOString() })}`);
      write({ type: "start", runId, meta: chosen.meta });
      chosen.client.send(`${EVENT}:run-go`, { runId });
      return runId;
    },
    /** The person's command went away: the page stops and gives back. */
    abandon() {
      stop("команда в терминале прервана");
    },
    answer(data, client) {
      const heard = answers.get(data?.runId);
      if (!heard) return;
      heard.push({
        client,
        ready: data?.ready === true,
        reasons: Array.isArray(data?.reasons) ? data.reasons.filter((reason) => typeof reason === "string") : [],
        meta: data?.meta ?? null,
      });
    },
    progress(data) {
      if (!current || data?.runId !== current.runId || typeof data?.line !== "string") return;
      current.write({ type: "progress", line: data.line });
    },
    /** A record measured while the run goes, from any page of the copy. */
    record(line) {
      if (!current) return null;
      line.run = current.runId;
      current.records.push(line);
      current.write({ type: "record", record: line });
      return current.runId;
    },
    done(data) {
      if (!current || data?.runId !== current.runId) return;
      const stopped = current.stopping;
      finish({
        ok: data?.ok === true && !stopped,
        error: stopped ?? (typeof data?.error === "string" ? data.error : null),
        excluded: Array.isArray(data?.excluded) ? data.excluded : [],
        refused: Array.isArray(data?.refused) ? data.refused : [],
        restored: Array.isArray(data?.restored) ? data.restored : [],
        material: data?.material ?? null,
        seconds: data?.seconds ?? null,
      });
    },
  };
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

      const pages = new Map();
      const hub = createRunHub({ pages, log: (line) => console.log(line) });

      server.ws.on(`${EVENT}:hello`, (data, client) => {
        const page = typeof data?.page === "string" ? data.page : "unknown";
        pages.set(client, page);
        client.socket?.on?.("close", () => pages.delete(client));
        client.send(`${EVENT}:on`, {});
        // A page that measures says so once per load: the journal shows the
        // probe is there before any action.
        console.log(`[frame-cost:on] page=${page}`);
      });
      server.ws.on(`${EVENT}:run-answer`, (data, client) => hub.answer(data, client));
      server.ws.on(`${EVENT}:run-progress`, (data) => hub.progress(data));
      server.ws.on(`${EVENT}:run-done`, (data) => hub.done(data));

      server.middlewares.use((request, response, next) => {
        if (request.url !== RUN_PATH) {
          next();
          return;
        }
        // Only the command in the terminal: a page in a browser sends its
        // origin and cannot send this header without asking first.
        if (request.method !== "POST" || request.headers.origin || request.headers[RUN_HEADER] !== "run") {
          response.statusCode = 403;
          response.end();
          return;
        }
        response.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" });
        let ended = false;
        const write = (line) => {
          if (!ended) response.write(`${JSON.stringify(line)}\n`);
        };
        const end = () => {
          if (ended) return;
          ended = true;
          response.end();
        };
        response.on("close", () => {
          if (!ended) {
            ended = true;
            hub.abandon();
          }
        });
        void hub.start({ write, end });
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
        hub.record(line);
        console.log(`${FRAME_COST_LINE} ${JSON.stringify(line)}`);
      });
    },
  };
}
