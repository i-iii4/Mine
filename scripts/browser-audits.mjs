#!/usr/bin/env node

import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { createAuditRunner, onlyAudits, skipsSpeedAudits } from "./browser-audit-runner.mjs";

const HOST = "127.0.0.1";
const STARTUP_TIMEOUT_MS = 20_000;
const SHUTDOWN_TIMEOUT_MS = 3_000;

function reserveFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, HOST, () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Failed to reserve a browser-audit port"));
        return;
      }
      const { port } = address;
      server.close((error) => {
        if (error) reject(error);
        else resolve(port);
      });
    });
  });
}

function waitForExit(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}

async function waitForServer(url, child, readLogs) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < STARTUP_TIMEOUT_MS) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Vite exited before readiness.\n${readLogs()}`);
    }
    try {
      const response = await fetch(url, { method: "HEAD" });
      if (response.ok) return;
    } catch {
      // The server has not bound the port yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Vite did not become ready within ${STARTUP_TIMEOUT_MS} ms.\n${readLogs()}`);
}

function runCommand(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: process.cwd(),
      env: process.env,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} failed with code=${code ?? "null"} signal=${signal ?? "none"}`));
    });
  });
}

async function stopProcess(child) {
  if (!child) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const signalTarget = process.platform === "win32" ? child.pid : -child.pid;
  try {
    process.kill(signalTarget, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }

  const exited = waitForExit(child);
  const timedOut = new Promise((resolve) => setTimeout(() => resolve(null), SHUTDOWN_TIMEOUT_MS));
  if (await Promise.race([exited, timedOut])) return;

  try {
    process.kill(signalTarget, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
  await waitForExit(child);
}

const COLD_SPACE_AUDIT = "scripts/cold-space-browser-audit.mjs";
const SIDEBAR_REORDER_AUDIT = "scripts/sidebar-reorder-audit.mjs";
const EDGE_STATES_AUDIT = "scripts/edge-states-audit.mjs";

/** The cold space's fixture: its snapshot and previews, made by the
 *  cold-space-audit binary. */
async function prepareColdSpace() {
  const coldSpaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mine-cold-space-browser-"));
  const coldSource = path.join(coldSpaceRoot, "source");
  const coldDerived = path.join(coldSpaceRoot, "derived");
  const coldPayload = path.join(coldSpaceRoot, "snapshot.json");
  fs.mkdirSync(coldSource);
  fs.mkdirSync(coldDerived);
  await runCommand("cargo", [
    "run",
    "-p",
    "mine",
    "--bin",
    "cold-space-audit",
    "--features",
    "tooling",
    "--locked",
    "--",
    coldSource,
    coldDerived,
    "2",
    "--fixture-count",
    "180",
    // A product space is cold in iCloud, not only on a local disk: one
    // picture of the fixture has its contents there, and indexing must
    // leave it there (SPEC_DEEP_AUDIT.md, Е7.8).
    "--icloud-media",
    "--browser-output",
    coldPayload,
  ]);
  const coldFirst = JSON.parse(fs.readFileSync(coldPayload, "utf8")).first.elements;
  const inIcloud = coldFirst.filter((element) => element.media_file?.endsWith("cold-icloud-image.png"));
  if (inIcloud.length === 0 || inIcloud.some((element) => element.width != null || element.height != null)) {
    throw new Error(`The cold space has no element whose picture waits in iCloud: ${JSON.stringify(inIcloud)}`);
  }
  return { coldSpaceRoot, coldDerived, coldPayload };
}

async function main() {
  // A run of the changed places (`verify:changed`) prepares only what its
  // audits need: the cold space's fixture builds Rust, the dev server starts Vite.
  const only = onlyAudits();
  const wants = (script) => !only || only.has(script);
  const cold = wants(COLD_SPACE_AUDIT) ? await prepareColdSpace() : null;
  const removeColdSpace = () => {
    if (cold) fs.rmSync(cold.coldSpaceRoot, { recursive: true, force: true });
  };

  const port = await reserveFreePort();
  const origin = `http://${HOST}:${port}`;
  const logs = [];
  // The dev server of the audits that check behaviour, not time: the
  // sidebar reorder and the edge states.
  const server = wants(SIDEBAR_REORDER_AUDIT) || wants(EDGE_STATES_AUDIT)
    ? spawn(
      "bun",
      ["run", "dev", "--", "--host", HOST, "--port", String(port), "--strictPort"],
      {
        cwd: process.cwd(),
        env: process.env,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      },
    )
    : null;
  const appendLog = (chunk) => {
    logs.push(chunk.toString());
    if (logs.length > 100) logs.shift();
  };
  server?.stdout.on("data", appendLog);
  server?.stderr.on("data", appendLog);

  let activeAudit = null;
  let shuttingDown = false;
  const onAuditChildChange = (child) => {
    activeAudit = child;
  };
  const runner = createAuditRunner({ skipSpeed: skipsSpeedAudits(), only });
  // The audits that measure time, left out between parts (skipsSpeedAudits).
  const SPEED = { speed: true };
  const { runAudit } = runner;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    const exitCode = signal === "SIGINT" ? 130 : 143;
    runner.stop(exitCode);
    void Promise.all([stopProcess(activeAudit), stopProcess(server)]).finally(() => {
      removeColdSpace();
      process.exit(exitCode);
    });
  };
  const interrupt = () => shutdown("SIGINT");
  const terminate = () => shutdown("SIGTERM");
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);

  try {
    if (server) await waitForServer(`${origin}/__sidebar-reorder-audit`, server, () => logs.join(""));
    // Builds its page for production and serves it itself: its frames are
    // the app's React, not the development build's.
    await runAudit("scripts/feed-scroll-audit.mjs", {}, onAuditChildChange);
    // WebKit, a recording of the page: pictures that are late while the feed
    // scrolls, which Chromium never shows.
    await runAudit("scripts/feed-images-audit.mjs", {}, onAuditChildChange);
    // WebKit and Chromium: the page's work when a page of the feed arrives
    // and when an element changes with 7 000 elements held.
    await runAudit("scripts/feed-growth-audit.mjs", {}, onAuditChildChange, [], SPEED);
    // Build their pages for production too: the graph's first paint, frames
    // and long tasks and the cold feed are the app's (AUDIT_PERFORMANCE.md, Пр3).
    await runAudit("scripts/graph-view-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/cold-space-browser-audit.mjs", cold ? {
      MINE_COLD_SPACE_SNAPSHOT_PATH: cold.coldPayload,
      MINE_COLD_SPACE_ASSET_ROOT: fs.realpathSync(
        path.join(cold.coldDerived, "cycle-1", "cache", "thumbs"),
      ),
    } : {}, onAuditChildChange);
    await runAudit("scripts/sidebar-reorder-audit.mjs", {
      MINE_SIDEBAR_REORDER_AUDIT_URL: `${origin}/__sidebar-reorder-audit`,
    }, onAuditChildChange);
    await runAudit("scripts/edge-states-audit.mjs", {
      MINE_EDGE_STATES_AUDIT_URL: `${origin}/edge-states.html`,
    }, onAuditChildChange);
    // Start and stop a Vite of their own (audit-vite.mjs).
    await runAudit("scripts/selection-menu-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/sidebar-action-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/top-row-wrap-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/glass-row-audit.mjs", {}, onAuditChildChange);
    // Headless Chromium on the GPU: the glass row costs nothing against the
    // solid one (SPEC_GLASS_ROW.md, СР19).
    await runAudit("scripts/glass-row-speed-audit.mjs", {}, onAuditChildChange);
    // The debug copy's frame cost run on the app's tab under a dev server of
    // its own: it goes to its end and gives everything back (СР19).
    await runAudit("scripts/frame-cost-run-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/glass-menu-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/detail-image-geometry-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/settings-menu-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/element-drag-scroll-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/menu-panel-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/fade-text-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/outside-window-audit.mjs", {}, onAuditChildChange);
    // Build the app's pages for production and act on them as a person
    // does: presses, right clicks, keys, drags (scripts/built-app-pages.mjs).
    await runAudit("scripts/menu-person-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/menu-open-frame-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/icloud-evicted-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/collection-create-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/tab-title-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/narrow-window-audit.mjs", {}, onAuditChildChange);
    // Builds its page for production; the Rust test of the full read builds
    // the tests optimised and runs with `bun run test:sidebar-strip`.
    await runAudit("scripts/sidebar-strip-audit.mjs", {}, onAuditChildChange, ["--skip-rust"]);
    await runAudit("scripts/reading-mode-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/editing-audit.mjs", {}, onAuditChildChange);
    // WebKit: the app's style-src on the dev server, and no `<style>` of the
    // editor's page without its nonce (ARCHITECTURE.md, 078).
    await runAudit("scripts/style-policy-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/focus-ring-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/paste-feed-audit.mjs", {}, onAuditChildChange);
    // WebKit: a held arrow over a feed of 855 elements, every frame read.
    await runAudit("scripts/feed-arrow-hold-audit.mjs", {}, onAuditChildChange);
    // WebKit: the bottom bar's entries stand exactly while their keys act,
    // through the element's closes, Grid and Graph, its text and the search.
    await runAudit("scripts/keyboard-hints-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/image-preview-motion-audit.mjs", {}, onAuditChildChange, [], SPEED);
    await runAudit("scripts/element-peek-motion-audit.mjs", {}, onAuditChildChange, [], SPEED);
    await runAudit("scripts/element-open-audit.mjs", {}, onAuditChildChange, [], SPEED);
    // WebKit, the built tab page: the full page laid out unseen on the
    // window's way to it is the one shown, not built again in the handover.
    await runAudit("scripts/element-full-page-handover-audit.mjs", {}, onAuditChildChange);
    // WebKit, the built tab page, every frame: the window's header goes with
    // its edges and the top row shows one row where it takes the element.
    await runAudit("scripts/element-full-page-rows-audit.mjs", {}, onAuditChildChange);
    await runAudit("scripts/tooltip-motion-audit.mjs", {}, onAuditChildChange, [], SPEED);
    await runAudit("scripts/swipe-scroller-audit.mjs", {}, onAuditChildChange);
    // WebKit: the search overlay's answers to typed and erased text, and its
    // list's scrolling under the pointer.
    await runAudit("scripts/search-overlay-audit.mjs", {}, onAuditChildChange);
    // The browser's measures only: the Rust test of the save's time builds
    // the tests optimised and runs with `bun run test:editing-perf`.
    await runAudit("scripts/editing-perf-audit.mjs", {}, onAuditChildChange, ["--skip-rust"], SPEED);
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", terminate);
    await stopProcess(activeAudit);
    await stopProcess(server);
    removeColdSpace();
  }
  // Every failed audit with its first line, and 1 when one failed.
  process.exitCode = runner.finish();
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
