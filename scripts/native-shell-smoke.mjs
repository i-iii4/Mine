import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { disposableAppHome } from "./disposable-app-home.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
// IPC verification needs WKWebView, not a second registered production app.
const APP_EXECUTABLE = join(ROOT, "target/debug/mine");
const outputPath = join(
  tmpdir(),
  `mine-native-shell-smoke-${process.pid}-${Date.now()}.json`,
);

if (process.platform !== "darwin") {
  throw new Error("native-shell smoke currently requires macOS WKWebView");
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      stdio: "inherit",
      ...options,
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} exited with code ${code} signal ${signal ?? "none"}`));
      }
    });
  });
}

async function waitForReport(child, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Mine exited before publishing the smoke report (${child.exitCode})`);
    }
    try {
      return JSON.parse(await readFile(outputPath, "utf8"));
    } catch (error) {
      if (!(error instanceof SyntaxError) && error?.code !== "ENOENT") throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timed out waiting for native-shell IPC report at ${outputPath}`);
}

async function stop(child) {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    new Promise((resolve) => setTimeout(resolve, 3_000)),
  ]);
  if (child.exitCode === null) child.kill("SIGKILL");
}

/** What `script`, JavaScript for Automation, prints. */
function automation(script) {
  return new Promise((resolve, reject) => {
    execFile("osascript", ["-l", "JavaScript", "-e", script], (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.trim());
    });
  });
}

/** The displays: their visible areas from the main display's top left, as
 *  Mine places a window, and which is the main one. */
async function displays() {
  const text = await automation(`ObjC.import("AppKit"); ObjC.import("CoreGraphics");
    var screens = $.NSScreen.screens, mainHeight = 0, all = [];
    for (var i = 0; i < screens.count; i++) {
      var screen = screens.objectAtIndex(i);
      var id = ObjC.unwrap(screen.deviceDescription.objectForKey("NSScreenNumber"));
      var v = screen.visibleFrame;
      var main = $.CGDisplayIsMain(id) !== 0;
      if (main) mainHeight = screen.frame.size.height;
      all.push({ main: main, x: v.origin.x, bottom: v.origin.y, width: v.size.width, height: v.size.height });
    }
    JSON.stringify(all.map(function (d) {
      return { main: d.main, x: d.x, y: mainHeight - (d.bottom + d.height), width: d.width, height: d.height };
    }))`);
  return JSON.parse(text);
}

/** The frames of the windows of `pid` on the screen, from the main display's
 *  top left, and their levels. */
async function windowsOf(pid) {
  const text = await automation(`ObjC.import("CoreGraphics");
    var list = ObjC.deepUnwrap(ObjC.castRefToObject(
      $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, $.kCGNullWindowID)));
    JSON.stringify(list.filter(function (w) { return w.kCGWindowOwnerPID === ${pid}; })
      .map(function (w) { return { level: w.kCGWindowLayer, frame: w.kCGWindowBounds }; }))`);
  return JSON.parse(text);
}

/** The process of the active app. */
function activePid() {
  return new Promise((resolve, reject) => {
    execFile("lsappinfo", ["info", "-only", "pid", "front"], (error, stdout) => {
      if (error) reject(error);
      else resolve(Number(stdout.match(/=(\d+)/)?.[1] ?? Number.NaN));
    });
  });
}

/**
 * A saved window on a display other than the main one comes back where it
 * was saved, and the launch takes no focus (SPEC_SYSTEM_RELIABILITY.md,
 * INV-05). Mine runs as the person's, from `windows.json` in a home of its
 * own, with `MINE_CHECK_INACTIVE=1`: it may not become the active app. A
 * window made at its place came up on the main display until 29.11.2026.
 * With one display the window is saved on it.
 */
async function savedWindowKeepsItsPlace() {
  const screens = await displays();
  const screen = screens.find((candidate) => !candidate.main) ?? screens[0];
  if (!screen) throw new Error("no display to save a window on");
  const frame = { x: screen.x + 40, y: screen.y + 40, width: 900, height: 600 };
  const run = await mkdtemp(join(tmpdir(), "mine-saved-window-"));
  const { appState, env } = disposableAppHome(run);
  const tab = randomBytes(16).toString("hex");
  const sidebar = { width_px: 288, collapsed: false };
  await mkdir(appState, { recursive: true });
  await writeFile(join(appState, "windows.json"), JSON.stringify({
    version: 2,
    windows: [{
      id: randomBytes(16).toString("hex"),
      frame,
      fullscreen: false,
      tabs: [{
        id: tab,
        space: { kind: "picker" },
        view: { location: { kind: "everything" }, mode: "grid", open_element: null, scroll_anchor: null, collection_filter: "" },
        sidebar,
      }],
      active_tab: tab,
      sidebar,
    }],
    window_surface: null,
  }, null, 2));
  const child = spawn(APP_EXECUTABLE, [], {
    cwd: ROOT,
    env: { ...env, MINE_CHECK_INACTIVE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output = [];
  child.stdout.on("data", (chunk) => output.push(String(chunk)));
  child.stderr.on("data", (chunk) => output.push(String(chunk)));
  try {
    const deadline = Date.now() + 30_000;
    let window;
    while (Date.now() < deadline && window === undefined) {
      if (child.exitCode !== null) throw new Error(`Mine exited before its window came (${child.exitCode})\n${output.join("").slice(-4_000)}`);
      if (await activePid() === child.pid) throw new Error("the inactive launch became the active app");
      window = (await windowsOf(child.pid)).find((seen) => seen.level === 0 && seen.frame.Width === frame.width);
      if (window === undefined) await new Promise((resolve) => setTimeout(resolve, 200));
    }
    if (window === undefined) throw new Error("the saved window never came to the screen");
    // What AppKit does to the window happens as it comes; a second look
    // after a while sees where it stayed.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    window = (await windowsOf(child.pid)).find((seen) => seen.level === 0 && seen.frame.Width === frame.width) ?? window;
    if (await activePid() === child.pid) throw new Error("the inactive launch became the active app");
    const at = { x: window.frame.X, y: window.frame.Y };
    if (Math.abs(at.x - frame.x) > 1 || Math.abs(at.y - frame.y) > 1) {
      throw new Error(`the window saved at ${frame.x},${frame.y} came up at ${at.x},${at.y}`);
    }
    return { saved: frame, shown: at, mainDisplay: screen.main };
  } finally {
    await stop(child);
    await rm(run, { recursive: true, force: true });
  }
}

let appProcess;
try {
  if (process.env.MINE_NATIVE_SMOKE_SKIP_BUILD !== "1") {
    await run("bunx", ["tauri", "build", "--debug", "--no-bundle"]);
  }

  appProcess = spawn(APP_EXECUTABLE, [], {
    cwd: ROOT,
    env: {
      ...process.env,
      MINE_NATIVE_SMOKE_OUTPUT: outputPath,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stderr = [];
  appProcess.stderr.on("data", (chunk) => stderr.push(String(chunk)));
  appProcess.stdout.on("data", (chunk) => stderr.push(String(chunk)));

  const report = await waitForReport(appProcess, 30_000).catch((error) => {
    throw new Error(`${error.message}\n${stderr.join("").slice(-8_000)}`);
  });
  if (report.status !== "ok") {
    throw new Error(`native command failed through IPC: ${report.status}`);
  }
  if (!String(report.location).includes("mine-native-shell-smoke=1")) {
    throw new Error(`native WebView did not load the smoke route: ${report.location}`);
  }
  if (!String(report.user_agent).includes("AppleWebKit")) {
    throw new Error(`expected a WKWebView user agent, received: ${report.user_agent}`);
  }

  await stop(appProcess);
  const savedWindow = await savedWindowKeepsItsPlace();

  console.log(JSON.stringify({
    ok: true,
    transport: "tauri-ipc",
    shell: "macos-wkwebview",
    vaultPath: report.vault_path,
    savedWindow,
  }));
} finally {
  if (appProcess) await stop(appProcess);
  await rm(outputPath, { force: true });
}
