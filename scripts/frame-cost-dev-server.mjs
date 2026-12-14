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
import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import os from "node:os";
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
/** How long a command waits for the copy to be ready: a Rust build and the
 *  copy's relaunch take a minute or two. */
const READY_MS = 5 * 60_000;
/** The copy's pages count as loaded when none has greeted for this long. */
export const QUIET_MS = 3000;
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
export function createRunHub({
  pages,
  log,
  askMs = ASK_MS,
  longestMs = RUN_LONGEST_MS,
  graceMs = STOP_GRACE_MS,
  readyMs = READY_MS,
  pollMs = 500,
  notReady = async () => null,
  whyClosed = () => null,
}) {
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
    /** The copy's log while a run goes. */
    get logFile() {
      return current?.logFile ?? null;
    },
    /** Starts a run once the copy is ready; `write` gets each line, `end`
     *  closes the answer, `gone` tells the command went away meanwhile. */
    async start({ write, end, gone = () => false }) {
      const refuse = (reasons) => {
        log(`${RUN_LINE} ${JSON.stringify({ type: "refused", reasons, at: new Date().toISOString() })}`);
        write({ type: "refused", reasons });
        end();
      };
      if (current) {
        refuse(["прогон уже идёт"]);
        return null;
      }
      // A copy being rebuilt or relaunched would close its page in the
      // middle of the run: wait for it to settle first.
      const deadline = Date.now() + readyMs;
      const settle = async (menuWindow) => {
        let told = null;
        for (;;) {
          const waiting = await notReady({ menuWindow });
          if (waiting === null) return true;
          if (gone()) return false;
          if (Date.now() >= deadline) {
            refuse([`копия не готова за ${Math.round(readyMs / 60_000)} мин: ${waiting}`]);
            return false;
          }
          if (waiting !== told) {
            told = waiting;
            write({ type: "progress", line: `жду копию: ${waiting}` });
          }
          await new Promise((resolve) => setTimeout(resolve, pollMs));
        }
      };
      if (!(await settle(false))) return null;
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
      // Menus in the menu window: its page answers too before the run.
      if (chosen.meta?.menus === "window" && !(await settle(true))) return null;
      if (current) {
        refuse(["прогон уже идёт"]);
        return null;
      }
      const onClose = async (code) => {
        const why = await whyClosed();
        finish({ ok: false, error: `страница отладочной копии закрылась или перезагрузилась посреди прогона (код ${code ?? "нет"})${why ? `: ${why}` : ""}; вид возвращается при её загрузке`, excluded: [], refused: [], restored: ["окна и прокрутка не возвращены: страница загрузилась заново"] });
      };
      chosen.client.socket?.on?.("close", onClose);
      current = {
        runId,
        logFile: copyLog(chosen.meta?.logFile),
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
        focusNote: typeof data?.focusNote === "string" ? data.focusNote : null,
        seconds: data?.seconds ?? null,
      });
    },
  };
}

/** The line the backend writes for each menu the menu window drew
 *  (src-tauri/src/menu_panel/mod.rs, `painted`; SPEC_MENU_WINDOW.md, МО72). */
export const PANEL_LINE = "element menu panel opened:";

/** The step times of the last menu window opening in `text`, a piece of the
 *  copy's log: each `*_ms` field of the line, and whether Mine was active.
 *  Null when the piece holds no such line. */
export function panelSteps(text) {
  const at = text.lastIndexOf(PANEL_LINE);
  if (at < 0) return null;
  const end = text.indexOf("\n", at);
  const line = text.slice(at + PANEL_LINE.length, end < 0 ? undefined : end);
  const steps = {};
  for (const match of line.matchAll(/(\w+_ms)=(-?\d+(?:\.\d+)?)/g)) steps[match[1]] = Number(match[2]);
  const active = /\bapp_active=(true|false)\b/.exec(line);
  if (active) steps.app_active = active[1] === "true";
  return Object.keys(steps).length > 0 ? steps : null;
}

/** The copy's log the page named, if it is one: a `.log` file in the
 *  user's `Library/Logs`. The dev server reads nothing else a page names. */
export function copyLog(named, home = os.homedir()) {
  if (typeof named !== "string" || !path.isAbsolute(named)) return null;
  const resolved = path.resolve(named);
  const logs = path.join(home, "Library", "Logs") + path.sep;
  return resolved.startsWith(logs) && resolved.endsWith(".log") ? resolved : null;
}

function logSize(file) {
  try {
    return statSync(file).size;
  } catch {
    return null;
  }
}

/** What the log got from `from` on, at most 256 KB; from the start when
 *  the log was set aside meanwhile and began anew. */
function logSince(file, from) {
  const size = logSize(file);
  if (size === null) return "";
  const start = size < from ? 0 : from;
  const length = Math.min(size - start, 256 * 1024);
  if (length <= 0) return "";
  const buffer = Buffer.alloc(length);
  const fd = openSync(file, "r");
  try {
    readSync(fd, buffer, 0, length, size - length > start ? size - length : start);
  } finally {
    closeSync(fd);
  }
  return buffer.toString("utf8");
}

/** The newest change among the Rust sources of `root`, ms since the epoch:
 *  `cargo tauri dev` rebuilds and relaunches the copy on any of them. */
export function rustSourcesChangedAt(root) {
  let newest = 0;
  const visit = (file) => {
    let info;
    try {
      info = statSync(file);
    } catch {
      return;
    }
    if (info.isDirectory()) {
      for (const name of readdirSync(file)) visit(path.join(file, name));
    } else if (info.mtimeMs > newest) {
      newest = info.mtimeMs;
    }
  };
  const crate = path.join(root, "src-tauri");
  visit(path.join(crate, "src"));
  for (const name of ["Cargo.toml", "build.rs"]) visit(path.join(crate, name));
  try {
    for (const name of readdirSync(crate)) if (/^tauri.*\.json$/.test(name)) visit(path.join(crate, name));
  } catch {
    // no crate: nothing to rebuild
  }
  return newest;
}

/** When the process `pid` started, ms since the epoch, to the second. */
async function startedAt(pid) {
  const at = Date.parse((await run("ps", ["-o", "lstart=", "-p", String(pid)])).trim());
  return Number.isFinite(at) ? at : null;
}

/**
 * Why the copy is not ready for a run, or null when it is: its process runs
 * the Rust sources as they are now (the build after the last save is done
 * and relaunched), its tab page (and, for `menuWindow`, its menu window's
 * page) greeted since the launch, and no page greeted for `QUIET_MS`.
 */
export function copyReadiness({ launched, sourcesAt, greetings, now, menuWindow }) {
  if (launched === null) return "копия не запущена (`bun run dev:side`) или её процесс не найден";
  if (sourcesAt > launched + 1000) return "идёт сборка Rust: исходники новее запущенной копии";
  const since = greetings.filter((greeting) => greeting.at >= launched);
  if (!since.some((greeting) => greeting.page === "tab")) return "страница вкладки ещё не загрузилась";
  if (menuWindow && !since.some((greeting) => greeting.page === "menu-window")) return "страница окна меню ещё не загрузилась";
  const last = Math.max(...since.map((greeting) => greeting.at));
  if (now - last < QUIET_MS) return "страницы копии загружаются";
  return null;
}

/** The Vite plugin. `enabled` defaults to a debug build under Tauri on a Mac.
 *  `findCopy` names the copy's process and its launch, ms since the epoch;
 *  a check without the app gives its own. */
export function frameCostPlugin({
  enabled = process.env.TAURI_ENV_DEBUG === "true" && process.platform === "darwin",
  findCopy = null,
} = {}) {
  return {
    name: "mine-frame-cost",
    apply: "serve",
    configureServer(server) {
      if (!enabled) return;
      const root = server.config.root;
      let appPid = null;
      const open = new Map();
      const logAt = new Map();
      let lastEnd = null;

      const read = async () => {
        if (appPid === null || !alive(appPid)) appPid = await findAppPid(root);
        const text = await run("ioreg", ["-r", "-c", "AGXDeviceUserClient", "-w0"]);
        return { at: performance.now(), parties: gpuParties(gpuClients(text), appPid) };
      };

      const pages = new Map();
      /** When each open page greeted. */
      const greeted = new Map();
      /** The files saved lately, for why a page reloaded. */
      const saved = [];
      server.watcher?.on?.("change", (file) => {
        saved.push({ file: path.relative(root, file), at: Date.now() });
        while (saved.length > 0 && Date.now() - saved[0].at > 10_000) saved.shift();
      });
      const launchedNow = async () => {
        if (findCopy) return findCopy();
        const pid = await findAppPid(root);
        return pid === null ? { pid, at: null } : { pid, at: await startedAt(pid) };
      };
      let runLaunch = null;
      const hub = createRunHub({
        pages,
        log: (line) => console.log(line),
        notReady: async ({ menuWindow }) => {
          const launch = await launchedNow();
          runLaunch = launch;
          return copyReadiness({
            launched: launch.at,
            sourcesAt: rustSourcesChangedAt(root),
            greetings: [...greeted.entries()].filter(([client]) => pages.has(client)).map(([client, at]) => ({ page: pages.get(client), at })),
            now: Date.now(),
            menuWindow,
          });
        },
        whyClosed: async () => {
          const launch = await launchedNow();
          if (runLaunch && launch.pid !== runLaunch.pid) return "копия перезапустилась (пересборка Rust)";
          const files = [...new Set(saved.filter((entry) => Date.now() - entry.at < 5000).map((entry) => entry.file))];
          return files.length > 0 ? `перед этим сохранены ${files.join(", ")}` : null;
        },
      });

      server.ws.on(`${EVENT}:hello`, (data, client) => {
        const page = typeof data?.page === "string" ? data.page : "unknown";
        pages.set(client, page);
        greeted.set(client, Date.now());
        client.socket?.on?.("close", () => {
          pages.delete(client);
          greeted.delete(client);
        });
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
        void hub.start({ write, end, gone: () => ended });
      });
      server.ws.on(`${EVENT}:begin`, (data) => {
        const id = data?.id;
        if (typeof id !== "string") return;
        const reading = read();
        open.set(id, reading);
        const log = hub.logFile;
        if (log) {
          const size = logSize(log);
          if (size !== null) logAt.set(id, { log, size });
        }
        setTimeout(() => {
          open.delete(id);
          logAt.delete(id);
        }, FORGET_MS).unref();
      });
      server.ws.on(`${EVENT}:drop`, (data) => {
        open.delete(data?.id);
        logAt.delete(data?.id);
      });
      server.ws.on(`${EVENT}:end`, async (data) => {
        const id = data?.id;
        const started = open.get(id);
        open.delete(id);
        const logged = logAt.get(id);
        logAt.delete(id);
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
        // A menu in the menu window: the backend's times of its steps, from
        // the line it wrote while the record ran (МО72).
        if (logged && data.record.action === "menu-open") {
          const steps = panelSteps(logSince(logged.log, logged.size));
          if (steps) line.panel = steps;
        }
        hub.record(line);
        console.log(`${FRAME_COST_LINE} ${JSON.stringify(line)}`);
      });
    },
  };
}
