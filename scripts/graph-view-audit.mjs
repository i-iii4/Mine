#!/usr/bin/env node
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { routeEntry, serveProductionPage } from "./audit-production-page.mjs";
import { isRefusedByDesign, refusedByDesignHashes } from "./app-style-policy.mjs";

const AUDIT_ROUTE = "/__graph-audit";
/** A page the caller serves instead, to measure it (a dev server's
 *  `/__graph-audit`, React's development build): by default the audit builds
 *  the route for production and serves it itself, so its first paint, frames
 *  and long tasks are the app's (AUDIT_PERFORMANCE.md, Пр3). */
const GIVEN_AUDIT_URL = process.env.MINE_GRAPH_AUDIT_URL;
let AUDIT_URL = GIVEN_AUDIT_URL;
const FIRST_PAINT_BUDGET_MS = 1_000;
const PAINT_WAIT_TIMEOUT_MS = 3_000;
const MAX_UNIQUE_IMAGE_REQUESTS = 48;
const MAX_LONG_TASK_MS = 100;
const MAX_P95_FRAME_MS = 32;
// A switch of the extra links redraws the new lines and stops (ГП4); a
// restarted simulation draws a frame on every tick for seconds.
const MAX_LINK_SWITCH_FRAMES = 5;

async function assertDevServerReady() {
  try {
    const response = await fetch(AUDIT_URL, { method: "HEAD" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (error) {
    throw new Error([
      `Graph audit route is not reachable: ${AUDIT_URL}`,
      "The server of the route did not answer.",
      `Original error: ${error instanceof Error ? error.message : String(error)}`,
    ].join("\n"), { cause: error });
  }
}

async function waitForGraphPaint(page, requireSettledFrame = false) {
  await page.waitForSelector("[data-graph-view] canvas");
  try {
    await page.waitForFunction((requireSettled) => {
      const canvas = document.querySelector("[data-graph-view] canvas");
      if (!(canvas instanceof HTMLCanvasElement) || canvas.width <= 0 || canvas.height <= 0) {
        return false;
      }
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) return false;
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const stride = Math.max(4, Math.floor(Math.min(canvas.width, canvas.height) / 180) * 4);
      let minX = canvas.width;
      let maxX = 0;
      let minY = canvas.height;
      let maxY = 0;
      for (let index = 3; index < pixels.length; index += stride) {
        if (pixels[index] <= 24) continue;
        if (!requireSettled) return true;
        const pixelIndex = (index - 3) / 4;
        const x = pixelIndex % canvas.width;
        const y = Math.floor(pixelIndex / canvas.width);
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
      // A collapse detector, not a layout-quality gate. The force layout is
      // sensitive to its parameters, so any threshold calibrated to how one
      // fixture happened to settle fails on non-regressions — the previous
      // 45% did exactly that, red at 43.8% while the graph looked fine. What
      // this must catch is the degenerate outcome only: every node painted in
      // one clump. A real layout spans 40–95% of the canvas; a collapsed one
      // spans a few percent. 10% separates the two with a wide margin on both
      // sides and no opinion about aesthetics.
      return maxX - minX >= canvas.width * 0.1
        && maxY - minY >= canvas.height * 0.1;
    }, requireSettledFrame, { timeout: PAINT_WAIT_TIMEOUT_MS });
  } catch (error) {
    const diagnostics = await page.evaluate(() => {
      const view = document.querySelector("[data-graph-view]");
      const canvas = view?.querySelector("canvas");
      return {
        audit: window.__MINE_GRAPH_AUDIT__ ?? null,
        route: view?.getAttribute("data-graph-snapshot-route") ?? null,
        canvas: canvas instanceof HTMLCanvasElement
          ? {
              width: canvas.width,
              height: canvas.height,
              clientWidth: canvas.clientWidth,
              clientHeight: canvas.clientHeight,
            }
          : null,
        bodyText: document.body.textContent?.trim() ?? "",
      };
    });
    throw new Error(
      `Graph paint timed out: ${JSON.stringify(diagnostics)}\n`
      + `${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

function nonBackgroundRatio(buffer) {
  const png = PNG.sync.read(buffer);
  const step = Math.max(1, Math.floor(Math.min(png.width, png.height) / 180));
  const histogram = new Map();
  let sampled = 0;
  for (let y = 0; y < png.height; y += step) {
    for (let x = 0; x < png.width; x += step) {
      const index = (png.width * y + x) << 2;
      const key = `${png.data[index] >> 3}:${png.data[index + 1] >> 3}:${png.data[index + 2] >> 3}`;
      histogram.set(key, (histogram.get(key) ?? 0) + 1);
      sampled += 1;
    }
  }
  const dominant = Math.max(0, ...histogram.values());
  return sampled > 0 ? 1 - dominant / sampled : 0;
}

function findAuditElementPixel(buffer) {
  const png = PNG.sync.read(buffer);
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const index = (png.width * y + x) << 2;
      const red = png.data[index];
      const green = png.data[index + 1];
      const blue = png.data[index + 2];
      if (red > 220 && green >= 45 && green <= 130 && blue < 110) {
        return { x, y };
      }
    }
  }
  return null;
}

function changedPixels(beforeBuffer, afterBuffer, maskBuffer) {
  const before = PNG.sync.read(beforeBuffer);
  const after = PNG.sync.read(afterBuffer);
  const mask = PNG.sync.read(maskBuffer);
  if (before.width !== after.width || before.height !== after.height
    || before.width !== mask.width || before.height !== mask.height) {
    throw new Error("Element hover changed the canvas dimensions");
  }
  let changed = 0;
  let outsideOutline = 0;
  const outsideSamples = [];
  const pixelCount = before.width * before.height;
  for (let index = 0; index < before.data.length; index += 4) {
    if (
      before.data[index] !== after.data[index]
      || before.data[index + 1] !== after.data[index + 1]
      || before.data[index + 2] !== after.data[index + 2]
      || before.data[index + 3] !== after.data[index + 3]
    ) {
      changed += 1;
      if (mask.data[index + 3] === 0) {
        outsideOutline += 1;
        if (outsideSamples.length < 8) outsideSamples.push({
          x: (index / 4) % before.width, y: Math.floor(index / 4 / before.width),
          before: [...before.data.slice(index, index + 4)], after: [...after.data.slice(index, index + 4)],
        });
      }
    }
  }
  return { ratio: pixelCount > 0 ? changed / pixelCount : 0, outsideOutline, outsideSamples };
}

async function canvasScreenshot(page) {
  const dataUrl = await page.locator("[data-graph-view] canvas").first().evaluate((canvas) => {
    if (!(canvas instanceof HTMLCanvasElement)) throw new Error("Graph canvas is missing");
    return canvas.toDataURL("image/png");
  });
  return Buffer.from(dataUrl.split(",", 2)[1], "base64");
}

async function assertNonblank(page, label) {
  const ratio = nonBackgroundRatio(await canvasScreenshot(page));
  if (ratio < 0.0005) {
    throw new Error(`${label}: graph canvas is blank (visible ratio ${ratio.toFixed(6)})`);
  }
  return ratio;
}

async function assertSemanticLinkPaint(page, label) {
  const stats = await page.evaluate(() => window.__MINE_GRAPH_LINK_PAINT__ ?? null);
  if (!stats || stats.curvedLinks === 0 || stats.dashedLinks === 0) {
    throw new Error(`${label}: semantic graph links were not painted: ${JSON.stringify(stats)}`);
  }
  return stats;
}

async function assertControlsFit(page, label) {
  const controlsLocator = page.locator("[data-graph-controls]");
  if (await controlsLocator.count() === 0) return;
  const result = await controlsLocator.evaluate((controls) => {
    const viewportWidth = document.documentElement.clientWidth;
    const rect = controls.getBoundingClientRect();
    const children = Array.from(controls.children).map((child) => child.getBoundingClientRect());
    const overlaps = [];
    for (let index = 0; index < children.length; index += 1) {
      for (let other = index + 1; other < children.length; other += 1) {
        const a = children[index];
        const b = children[other];
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (overlapX > 0.5 && overlapY > 0.5) overlaps.push([index, other]);
      }
    }
    return {
      withinViewport: rect.left >= 0 && rect.right <= viewportWidth,
      horizontalOverflow: controls.scrollWidth > controls.clientWidth + 1,
      overlaps,
    };
  });
  if (!result.withinViewport || result.horizontalOverflow || result.overlaps.length > 0) {
    throw new Error(`${label}: graph controls overlap or overflow: ${JSON.stringify(result)}`);
  }
}

async function assertRemovedGraphControls(page, label) {
  const visible = await page.evaluate(() => ({
    search: document.querySelector('[aria-label="Search graph"]') !== null,
    filters: document.querySelector('[aria-label="Graph filters"]') !== null,
    scope: document.querySelector('[aria-label="Graph scope"]') !== null,
    unresolved: Array.from(document.querySelectorAll("*"))
      .some((node) => node.textContent?.trim() === "Unresolved"),
  }));
  if (Object.values(visible).some(Boolean)) {
    throw new Error(`${label}: removed Graph controls are visible: ${JSON.stringify(visible)}`);
  }
}

async function installFrameProbe(page) {
  await page.evaluate(() => {
    const state = { frames: [], longTasks: [] };
    window.__MINE_GRAPH_FRAME_PROBE__ = state;
    let last = performance.now();
    const tick = (now) => {
      state.frames.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) state.longTasks.push(entry.duration);
      });
      observer.observe({ type: "longtask", buffered: false });
    } catch {
      // Long Task API is optional in embedded Chromium variants.
    }
  });
}

async function resetFrameProbe(page) {
  await page.evaluate(() => {
    const state = window.__MINE_GRAPH_FRAME_PROBE__;
    if (!state) return;
    state.frames = [];
    state.longTasks = [];
  });
}

async function readFrameProbe(page) {
  return page.evaluate(() => {
    const state = window.__MINE_GRAPH_FRAME_PROBE__ ?? { frames: [], longTasks: [] };
    const frames = state.frames.slice().sort((a, b) => a - b);
    const p95 = frames[Math.max(0, Math.ceil(frames.length * 0.95) - 1)] ?? 0;
    return {
      frameCount: frames.length,
      p95FrameMs: p95,
      maxLongTaskMs: Math.max(0, ...state.longTasks),
    };
  });
}

async function exerciseZoomAndPan(page) {
  const canvas = page.locator("[data-graph-view] canvas").first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Graph canvas has no bounding box");
  const centerX = box.x + box.width / 2;
  const centerY = box.y + box.height / 2;
  await resetFrameProbe(page);
  await page.mouse.move(centerX, centerY);
  for (let index = 0; index < 10; index += 1) {
    await page.mouse.wheel(0, index % 2 === 0 ? -80 : 80);
  }
  await page.mouse.down();
  await page.mouse.move(centerX + 100, centerY + 30, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(250);
  return readFrameProbe(page);
}

async function waitForGraphRest(page, canvas) {
  // A fixed delay races the force simulation (its cooldown is eight seconds).
  // Pixels can look stable while subpixel coordinates still drift. Observe
  // both exact drawing coordinates and pixels before comparing hover paint.
  await canvas.evaluate((node) => {
    const context = node.getContext("2d");
    const originalClearRect = context.clearRect;
    const originalDrawImage = context.drawImage;
    let coordinates = [];
    const probe = { geometry: null, geometrySince: performance.now() };
    context.drawImage = function (image, ...args) {
      coordinates.push(args);
      return originalDrawImage.call(this, image, ...args);
    };
    context.clearRect = function (...args) {
      if (coordinates.length > 0) {
        const geometry = JSON.stringify(coordinates);
        if (probe.geometry !== geometry) {
          probe.geometry = geometry;
          probe.geometrySince = performance.now();
        }
      }
      coordinates = [];
      return originalClearRect.apply(this, args);
    };
    probe.finish = () => {
      context.drawImage = originalDrawImage;
      context.clearRect = originalClearRect;
    };
    window.__MINE_GRAPH_STABLE_GEOMETRY__ = probe;
  });
  try {
    await page.waitForFunction(() => {
      const geometry = window.__MINE_GRAPH_STABLE_GEOMETRY__;
      if (!geometry) throw new Error("Graph route reloaded while waiting for the simulation to settle");
      const canvas = document.querySelector("[data-graph-view] canvas");
      const frame = canvas.toDataURL("image/png");
      const previous = window.__MINE_GRAPH_STABLE_FRAME__;
      if (!previous || previous.frame !== frame) {
        window.__MINE_GRAPH_STABLE_FRAME__ = { frame, since: performance.now() };
        return false;
      }
      return performance.now() - previous.since >= 500
        && geometry.geometry !== null && performance.now() - geometry.geometrySince >= 500;
    }, undefined, { polling: 100, timeout: 10_000 });
  } finally {
    await page.evaluate(() => window.__MINE_GRAPH_STABLE_GEOMETRY__?.finish());
  }
}

async function installElementHoverProbe(canvas, target) {
  // Trace the element's real edge, not its hover paint: the stroke the element
  // draws right after its picture, the buttons' 0.5 CSS px edge inside the
  // thumbnail's clipping path (DESIGN_SYSTEM.md, «Элемент на графе»; user's
  // decision of 22.10.2026). The only permitted pixel changes are that
  // stroke. This catches enlargement, inner-image changes and changes to
  // other nodes without allowing an arbitrary percentage of the canvas to
  // change.
  await canvas.evaluate((node, point) => {
    const context = node.getContext("2d");
    const mask = document.createElement("canvas");
    mask.width = node.width;
    mask.height = node.height;
    const maskContext = mask.getContext("2d");
    const colorProbe = document.createElement("span");
    colorProbe.className = "bg-chrome";
    // Every element carries the buttons' edge at rest, a step and a half of the
    // quiet line off its face `--chrome`, and the pointer works it out from
    // the face with the state layer (SPEC_COLOR_RULES.md, К10): the rest
    // edge on the same path is allowed, only the lit one counts.
    colorProbe.style.textDecorationColor =
      "oklch(from var(--chrome) clamp(0, calc(l + var(--macos-outline-step)), 1) 0 0)";
    colorProbe.style.columnRuleColor =
      "oklch(from color-mix(in srgb, var(--chrome), var(--foreground) var(--active-alpha)) clamp(0, calc(l + var(--macos-outline-step)), 1) 0 0)";
    document.body.appendChild(colorProbe);
    maskContext.strokeStyle = getComputedStyle(colorProbe).textDecorationColor;
    const restColor = maskContext.strokeStyle;
    maskContext.strokeStyle = getComputedStyle(colorProbe).columnRuleColor;
    const expectedColor = maskContext.strokeStyle;
    colorProbe.remove();

    const originals = new Map();
    const replace = (name, wrapper) => {
      originals.set(name, context[name]);
      context[name] = wrapper(context[name]);
    };
    let commands = [];
    // The audit element's picture is drawn and its edge comes next.
    let edgeNext = false;
    const probe = { strokes: 0, errors: [], finish: null };
    replace("beginPath", (original) => function (...args) {
      commands = [];
      return original.apply(this, args);
    });
    for (const name of ["moveTo", "lineTo", "arcTo", "closePath"]) {
      replace(name, (original) => function (...args) {
        commands.push([name, ...args]);
        return original.apply(this, args);
      });
    }
    replace("drawImage", (original) => function (image, ...args) {
      if (image instanceof HTMLImageElement && image.src.includes("/audit-2.svg")
        && this.isPointInPath(point.x, point.y)) {
        edgeNext = true;
      }
      return original.call(this, image, ...args);
    });
    replace("stroke", (original) => function (...args) {
      if (edgeNext && this.isPointInPath(point.x, point.y)) {
        edgeNext = false;
        const transform = this.getTransform();
        const cssScale = Math.hypot(transform.a, transform.b) / devicePixelRatio;
        const lit = this.strokeStyle === expectedColor;
        if (Math.abs(this.lineWidth * cssScale - 0.5) > 1e-6
          || (!lit && this.strokeStyle !== restColor) || this.globalAlpha !== 1
          || this.getLineDash().length !== 0 || this.shadowBlur !== 0
          || this.shadowOffsetX !== 0 || this.shadowOffsetY !== 0
          || this.globalCompositeOperation !== "source-over") {
          if (probe.errors.length === 0) probe.errors.push({
            width: this.lineWidth * cssScale, color: this.strokeStyle, expectedColor, restColor,
            alpha: this.globalAlpha, dash: this.getLineDash(), shadow: this.shadowBlur,
            shadowX: this.shadowOffsetX, shadowY: this.shadowOffsetY,
            composition: this.globalCompositeOperation,
          });
        }
        maskContext.resetTransform();
        maskContext.clearRect(0, 0, mask.width, mask.height);
        maskContext.setTransform(transform);
        maskContext.lineWidth = 0.5 / cssScale;
        maskContext.strokeStyle = "white";
        maskContext.beginPath();
        for (const [name, ...values] of commands) maskContext[name](...values);
        maskContext.stroke();
        if (lit) probe.strokes += 1;
      }
      return original.apply(this, args);
    });
    probe.finish = () => {
      for (const [name, original] of originals) context[name] = original;
      return { strokes: probe.strokes, errors: probe.errors, mask: mask.toDataURL("image/png") };
    };
    window.__MINE_GRAPH_HOVER_PROBE__ = probe;
  }, target);
}

async function verifyElementHoverOutline(page) {
  const canvas = page.locator("[data-graph-view] canvas").first();
  await waitForGraphRest(page, canvas);
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Graph canvas has no bounding box for hover verification");
  const before = await canvasScreenshot(page);
  const target = findAuditElementPixel(before);
  if (!target) throw new Error("Could not locate the red audit thumbnail in graph pixels");
  await installElementHoverProbe(canvas, target);
  let probe;
  let after;
  try {
    // The pointer's own step onto the element: a report at another point. A node
    // with no step under the pointer answers nothing (SPEC_ELEMENT_STATES.md, С7.5).
    await page.mouse.move(box.x + target.x - 1, box.y + target.y);
    await page.mouse.move(box.x + target.x, box.y + target.y);
    await page.waitForSelector("[data-graph-element-hover-preview]", { timeout: 2000 });
    after = await canvasScreenshot(page);
  } finally {
    probe = await page.evaluate(() => window.__MINE_GRAPH_HOVER_PROBE__?.finish());
  }
  if (!probe) throw new Error("Graph route reloaded during hover verification");
  if (probe.strokes === 0 || probe.errors.length > 0) {
    throw new Error(`Element hover must work out its 0.5px edge: ${JSON.stringify({
      strokes: probe.strokes, errors: probe.errors,
    })}`);
  }
  const mask = Buffer.from(probe.mask.split(",", 2)[1], "base64");
  const changed = changedPixels(before, after, mask);
  if (changed.ratio === 0 || changed.outsideOutline !== 0) {
    throw new Error(`Element hover changed outside its 0.5px edge: ${JSON.stringify(changed)}`);
  }
  await page.mouse.move(box.x + 8, box.y + 8);
  return changed.ratio;
}

function pixelAt(buffer, point) {
  const png = PNG.sync.read(buffer);
  const index = (png.width * point.y + point.x) << 2;
  return [...png.data.slice(index, index + 4)];
}

async function waitForStableCanvas(page) {
  // The hover fades over at most 150 ms; a frame unchanged for twice that
  // long has finished both the fade and the hover's own redraw.
  await page.evaluate(() => {
    delete window.__MINE_GRAPH_STABLE_FRAME__;
  });
  await page.waitForFunction(() => {
    const canvas = document.querySelector("[data-graph-view] canvas");
    const frame = canvas.toDataURL("image/png");
    const previous = window.__MINE_GRAPH_STABLE_FRAME__;
    if (!previous || previous.frame !== frame) {
      window.__MINE_GRAPH_STABLE_FRAME__ = { frame, since: performance.now() };
      return false;
    }
    return performance.now() - previous.since >= 300;
  }, undefined, { polling: 100, timeout: 5_000 });
}

// Waits until the canvas pixel at `point` is within `tolerance` of `wanted`
// on every channel; false when it never gets there.
async function waitForCanvasPixel(page, point, wanted, tolerance) {
  try {
    await page.waitForFunction(({ x, y, rgb, within }) => {
      const canvas = document.querySelector("[data-graph-view] canvas");
      const context = canvas?.getContext("2d");
      if (!context) return false;
      const pixel = context.getImageData(x, y, 1, 1).data;
      return rgb.every((channel, index) => Math.abs(pixel[index] - channel) <= within);
    }, { x: point.x, y: point.y, rgb: wanted, within: tolerance }, { polling: 50, timeout: 3_000 });
    return true;
  } catch {
    return false;
  }
}

async function verifyCollectionHoverDimming(page) {
  // SPEC_GRAPH_VIEW.md, «Приглушение при наведении на коллекцию». The red
  // audit thumbnail is a Research element (GraphAuditRoute: element i is in
  // collection i % 6 and draws audit-(i % 6).svg). Resting on Design must dim
  // that pixel to the element drawn at the colour law's graph context share
  // (`GRAPH_CONTEXT_OPACITY`) over the canvas, once the hover intent engine
  // has answered; moving on to Research must leave it as it was; leaving
  // must bring it back. That element hover dims nothing is the zero-change check
  // of verifyElementHoverOutline.
  const canvas = page.locator("[data-graph-view] canvas").first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Graph canvas has no bounding box for collection hover");
  const before = await canvasScreenshot(page);
  const target = findAuditElementPixel(before);
  if (!target) throw new Error("Could not locate the red audit thumbnail for collection hover");
  const labels = await page.evaluate(() => window.__MINE_GRAPH_LABELS__ ?? {});
  const design = labels.Design;
  const research = labels.Research;
  if (!design || !research) {
    throw new Error(`Collection pills were not painted: ${JSON.stringify(labels)}`);
  }
  const expected = await page.evaluate(async () => {
    // The share comes from the colour law itself, not from what the graph
    // happens to draw: the audit's own page publishes it, a dev server
    // serves the module.
    const GRAPH_CONTEXT_OPACITY = window.__MINE_GRAPH_CONTEXT_OPACITY__
      ?? (await import("/src/lib/colorLaw.ts")).GRAPH_CONTEXT_OPACITY;
    const probe = document.createElement("span");
    document.body.appendChild(probe);
    probe.style.backgroundColor = "var(--background)";
    const background = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const pixel = document.createElement("canvas");
    pixel.width = 1;
    pixel.height = 1;
    const context = pixel.getContext("2d", { willReadFrequently: true });
    context.fillStyle = background;
    context.fillRect(0, 0, 1, 1);
    return { opacity: GRAPH_CONTEXT_OPACITY, canvas: [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)] };
  });
  const original = pixelAt(before, target);
  const dimmedTarget = original.slice(0, 3)
    .map((channel, index) => expected.opacity * channel + (1 - expected.opacity) * expected.canvas[index]);

  // The dimming waits for the engine's dwell (SPEC_ELEMENT_STATES.md, С7.1),
  // so each step first waits for the pixel to arrive, then for the fade to end.
  await page.mouse.move(box.x + design.x, box.y + design.y);
  await waitForCanvasPixel(page, target, dimmedTarget, 4);
  await waitForStableCanvas(page);
  const dimmed = pixelAt(await canvasScreenshot(page), target);
  await page.mouse.move(box.x + research.x, box.y + research.y);
  await waitForCanvasPixel(page, target, original.slice(0, 3), 2);
  await waitForStableCanvas(page);
  const lit = pixelAt(await canvasScreenshot(page), target);
  await page.mouse.move(box.x + 8, box.y + 8);
  await waitForStableCanvas(page);
  const restored = pixelAt(await canvasScreenshot(page), target);

  const near = (actual, wanted, tolerance) => wanted
    .every((channel, index) => Math.abs(actual[index] - channel) <= tolerance);
  const report = { target, original, dimmed, dimmedTarget, lit, restored, opacity: expected.opacity };
  if (Math.abs(dimmed[0] - original[0]) < 20 || !near(dimmed, dimmedTarget, 4)) {
    throw new Error(`Resting on Design must dim a Research element to GRAPH_CONTEXT_OPACITY: ${JSON.stringify(report)}`);
  }
  if (!near(lit, original.slice(0, 3), 2)) {
    throw new Error(`Moving on to Research must leave its own element as it was: ${JSON.stringify(report)}`);
  }
  if (!near(restored, original.slice(0, 3), 2)) {
    throw new Error(`Leaving the collection must bring the graph back: ${JSON.stringify(report)}`);
  }
  return { opacity: Number(expected.opacity.toFixed(3)), original, dimmed, lit, restored };
}

async function waitForCanvasAtRest(page) {
  // The canvas stops redrawing once its engine has stopped and nothing else
  // asks for a frame: no frame for 600 ms is a layout at rest.
  await page.waitForFunction(() => {
    const frame = window.__MINE_GRAPH_FRAME__;
    const now = performance.now();
    if (frame.seen !== frame.count) {
      frame.seen = frame.count;
      frame.seenAt = now;
      return false;
    }
    return now - frame.seenAt >= 600;
  }, undefined, { polling: 100, timeout: 15_000 });
  return page.evaluate(() => {
    const { count, images, dashed } = window.__MINE_GRAPH_FRAME__;
    return { count, images: JSON.stringify(images), dashed };
  });
}

async function switchExtraLinks(page, shown) {
  const before = await page.evaluate(() => window.__MINE_GRAPH_FRAME__.count);
  await page.locator("[data-graph-audit-links]").click();
  await page.waitForFunction((wanted) => (
    window.__MINE_GRAPH_AUDIT__?.lastOptions?.include_wikilinks === wanted
  ), shown);
  await page.waitForFunction((count) => window.__MINE_GRAPH_FRAME__.count > count, before);
  const after = await waitForCanvasAtRest(page);
  return { ...after, frames: after.count - before };
}

async function verifyLinkSwitchKeepsLayout(page) {
  // SPEC_GRAPH_VIEW.md, «Панель графа», ГП4: switching the extra kinds of
  // link off and on takes their dashed lines away and brings them back, and
  // leaves every element and pill where it was. The new lines are drawn in a
  // frame or two; a restarted simulation would redraw for seconds and move
  // the pictures.
  const atRest = await waitForCanvasAtRest(page);
  if (atRest.dashed === 0) {
    throw new Error(`The audit graph drew no dashed lines to switch off: ${JSON.stringify(atRest)}`);
  }
  const off = await switchExtraLinks(page, false);
  const on = await switchExtraLinks(page, true);
  const report = {
    dashedAtRest: atRest.dashed,
    dashedOff: off.dashed,
    dashedOn: on.dashed,
    framesOff: off.frames,
    framesOn: on.frames,
  };
  if (off.dashed !== 0 || on.dashed === 0) {
    throw new Error(`Switching the extra links must take the dashed lines away and back: ${JSON.stringify(report)}`);
  }
  if (off.images !== atRest.images || on.images !== atRest.images) {
    throw new Error(`Switching the extra links moved the layout: ${JSON.stringify(report)}`);
  }
  if (off.frames > MAX_LINK_SWITCH_FRAMES || on.frames > MAX_LINK_SWITCH_FRAMES) {
    throw new Error(`Switching the extra links restarted the simulation: ${JSON.stringify(report)}`);
  }
  return report;
}

// The collection whose pill is renamed, a name another collection has, and
// the name it takes (GraphAuditRoute: the route refuses a taken name).
const RENAMED_PILL = "Archives";
const TAKEN_NAME = "Systems";
const NEW_PILL_NAME = "Archives 2";
/// How far the field's centre may stand from the pill's, in CSS pixels.
const FIELD_ON_PILL_TOLERANCE_PX = 1;
/// How far the renamed pill's first frame may stand from where the field
/// stood: one tick of a reheated layout, far less than a pill entering anew.
const RENAMED_PILL_PLACE_TOLERANCE_PX = 6;

async function canvasOrigin(page) {
  const box = await page.locator("[data-graph-view] canvas").first().boundingBox();
  if (!box) throw new Error("Graph canvas has no bounding box");
  return box;
}

async function paintedLabels(page) {
  return page.evaluate(() => ({ ...window.__MINE_GRAPH_LABELS__ }));
}

/** The field's anchor centre and box, in the canvas's CSS pixels. */
async function nameAnchorCenter(page, origin) {
  const box = await page.locator("[data-graph-collection-name-anchor]").boundingBox();
  if (!box) throw new Error("The name field's anchor is missing");
  return { x: box.x + box.width / 2 - origin.x, y: box.y + box.height / 2 - origin.y, box };
}

async function openPillMenu(page, origin, center) {
  const point = { x: origin.x + center.x, y: origin.y + center.y };
  await page.mouse.move(point.x, point.y, { steps: 4 });
  await page.mouse.click(point.x, point.y, { button: "right" });
  const menu = page.locator('[role="menu"]');
  await menu.waitFor({ state: "visible", timeout: 3_000 });
  return { menu, point };
}

async function renameFromMenu(page, menu) {
  await menu.getByRole("menuitem", { name: "Rename" }).click();
  const input = page.locator("[data-graph-collection-name-input]");
  await input.waitFor({ state: "visible", timeout: 3_000 });
  await menu.waitFor({ state: "detached", timeout: 3_000 });
  return input;
}

async function verifyCollectionMenuAndRename(page) {
  // SPEC_GRAPH_VIEW.md, «Меню коллекции и переименование на месте» (user's
  // decision of 24.11.2026): a right click on a pill opens the sidebar row's
  // menu at the pointer; Rename puts a field with the pill's look on the
  // pill, name selected; a taken name shakes the field and its reason stands
  // under it; Escape keeps the old name; the field stays on its pill as the
  // camera zooms about another point; Enter saves, and the renamed pill
  // stands where the field stood.
  await waitForCanvasAtRest(page);
  const origin = await canvasOrigin(page);
  const pill = (await paintedLabels(page))[RENAMED_PILL];
  if (!pill) throw new Error(`The ${RENAMED_PILL} pill was not painted`);

  const opening = await openPillMenu(page, origin, pill);
  let menu = opening.menu;
  const point = opening.point;
  const items = await menu.getByRole("menuitem").allTextContents();
  const menuBox = await menu.boundingBox();
  const corners = [
    [menuBox.x, menuBox.y],
    [menuBox.x + menuBox.width, menuBox.y],
    [menuBox.x, menuBox.y + menuBox.height],
    [menuBox.x + menuBox.width, menuBox.y + menuBox.height],
  ];
  const cornerDistance = Math.min(...corners.map(([x, y]) => Math.hypot(x - point.x, y - point.y)));
  if (JSON.stringify(items) !== JSON.stringify(["Rename", "Reveal in Finder", "Delete"]) || cornerDistance > 8) {
    throw new Error(`A right click on a pill must open the collection's menu at the pointer: ${JSON.stringify({ items, menuBox, point })}`);
  }

  let input = await renameFromMenu(page, menu);
  const opened = await input.evaluate((field) => {
    const style = getComputedStyle(field);
    const measure = document.createElement("canvas").getContext("2d");
    measure.font = `400 14px ${style.fontFamily}`;
    return {
      value: field.value,
      focused: document.activeElement === field,
      selection: [field.selectionStart, field.selectionEnd],
      height: field.getBoundingClientRect().height,
      width: field.getBoundingClientRect().width,
      // The pill's width as the canvas draws it: text, 12 px inside on both
      // sides and its 1 px line (canvas.ts, measureCollectionLabelWidth).
      pillWidth: Math.ceil(measure.measureText(field.value).width + 12 * 2 + 2),
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      radius: Number.parseFloat(style.borderTopLeftRadius),
    };
  });
  const atOpen = await nameAnchorCenter(page, origin);
  const offPill = Math.hypot(atOpen.x - pill.x, atOpen.y - pill.y);
  if (
    opened.value !== RENAMED_PILL || !opened.focused
    || opened.selection[0] !== 0 || opened.selection[1] !== RENAMED_PILL.length
    || Math.abs(opened.height - 28) > 0.5 || Math.abs(opened.width - opened.pillWidth) > 2
    || !opened.fontFamily.startsWith("system-ui") || opened.fontSize !== "14px" || opened.fontWeight !== "400"
    || opened.radius < 14 || offPill > FIELD_ON_PILL_TOLERANCE_PX
  ) {
    throw new Error(`Rename must put a field with the pill's look on the pill, its name selected: ${JSON.stringify({ opened, atOpen, pill, offPill })}`);
  }

  await page.keyboard.type(TAKEN_NAME);
  await page.keyboard.press("Enter");
  const shook = await page.locator("[data-graph-collection-name-input][data-name-refused]")
    .waitFor({ state: "attached", timeout: 1_000 }).then(() => true, () => false);
  const notice = page.locator("[data-graph-collection-name-notice]");
  await notice.waitFor({ state: "visible", timeout: 2_000 });
  // Measured where it lands, not on its way in.
  await notice.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
  const noticeText = await notice.textContent();
  const noticeBox = await notice.boundingBox();
  const fieldBox = await input.boundingBox();
  await page.locator("[data-graph-collection-name-input][data-name-refused]").waitFor({ state: "detached", timeout: 2_000 });
  const kept = await input.inputValue();
  if (!shook || !noticeText?.includes("already exists") || noticeBox.y < fieldBox.y + fieldBox.height || kept !== TAKEN_NAME) {
    throw new Error(`A taken name must shake the field and stand its reason under it: ${JSON.stringify({ shook, noticeText, noticeBox, fieldBox, kept })}`);
  }

  await page.keyboard.press("Escape");
  await input.waitFor({ state: "detached", timeout: 2_000 });
  const renamedAfterEscape = await page.evaluate(() => window.__MINE_GRAPH_AUDIT__.renamed.length);
  if (renamedAfterEscape !== 0) throw new Error("Escape must keep the old name");

  // Zoom about a point away from the field: the pill moves and scales its
  // place on screen; the field must stand on it. Two other pills give the
  // camera's change, since a zoom moves nothing in graph coordinates.
  await waitForCanvasAtRest(page);
  const restPill = (await paintedLabels(page))[RENAMED_PILL];
  ({ menu } = await openPillMenu(page, origin, restPill));
  input = await renameFromMenu(page, menu);
  const before = await paintedLabels(page);
  const anchorBefore = await nameAnchorCenter(page, origin);
  await page.mouse.move(origin.x + origin.width * 0.3, origin.y + origin.height * 0.7, { steps: 6 });
  await page.mouse.wheel(0, -240);
  await waitForCanvasAtRest(page);
  const after = await paintedLabels(page);
  const anchorAfter = await nameAnchorCenter(page, origin);
  const one = "Design";
  const two = "Research";
  const scale = Math.hypot(after[one].x - after[two].x, after[one].y - after[two].y)
    / Math.hypot(before[one].x - before[two].x, before[one].y - before[two].y);
  const expected = {
    x: after[one].x + (anchorBefore.x - before[one].x) * scale,
    y: after[one].y + (anchorBefore.y - before[one].y) * scale,
  };
  const followMiss = Math.hypot(anchorAfter.x - expected.x, anchorAfter.y - expected.y);
  const stillEditing = await input.evaluate((field) => document.activeElement === field);
  if (Math.abs(scale - 1) < 0.05 || followMiss > FIELD_ON_PILL_TOLERANCE_PX || !stillEditing) {
    throw new Error(`The field must stay on its pill through a zoom: ${JSON.stringify({ scale, expected, anchorAfter, followMiss, stillEditing })}`);
  }

  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(NEW_PILL_NAME);
  await page.keyboard.press("Enter");
  await input.waitFor({ state: "detached", timeout: 3_000 });
  await page.waitForFunction((name) => window.__MINE_GRAPH_LABEL_FIRST__?.[name] !== undefined, NEW_PILL_NAME, { timeout: 3_000 })
    .catch(async (error) => {
      const seen = await page.evaluate(() => ({
        renamed: window.__MINE_GRAPH_AUDIT__.renamed,
        loads: window.__MINE_GRAPH_AUDIT__.loadCount,
        frames: window.__MINE_GRAPH_FRAME__.count,
        status: document.querySelector("[data-graph-selection-status]")?.textContent,
        labels: Object.keys(window.__MINE_GRAPH_LABELS__),
        notice: document.querySelector("[data-graph-collection-name-notice]")?.textContent ?? null,
      }));
      throw new Error(`The renamed pill was never painted: ${JSON.stringify(seen)}`, { cause: error });
    });
  const renamed = await page.evaluate(() => window.__MINE_GRAPH_AUDIT__.renamed);
  const firstPaint = await page.evaluate((name) => window.__MINE_GRAPH_LABEL_FIRST__[name], NEW_PILL_NAME);
  const placeMiss = Math.hypot(firstPaint.x - anchorAfter.x, firstPaint.y - anchorAfter.y);
  if (
    JSON.stringify(renamed) !== JSON.stringify([{ from: RENAMED_PILL, to: NEW_PILL_NAME }])
    || placeMiss > RENAMED_PILL_PLACE_TOLERANCE_PX
  ) {
    throw new Error(`Enter must save the name, and the pill must stand where its field stood: ${JSON.stringify({ renamed, firstPaint, anchorAfter, placeMiss })}`);
  }
  await waitForCanvasAtRest(page);
  return {
    menuCornerDistance: Number(cornerDistance.toFixed(2)),
    fieldOffPill: Number(offPill.toFixed(2)),
    zoomScale: Number(scale.toFixed(3)),
    fieldFollowMiss: Number(followMiss.toFixed(2)),
    renamedPlaceMiss: Number(placeMiss.toFixed(2)),
  };
}

/// How far a pill's first frame may stand from the middle of the frame when
/// it is pinned there, in CSS pixels: rounding of the canvas transform.
const ENTRY_CENTRE_TOLERANCE_PX = 1.5;
/// How far the first frame after a switch may move a pill the graph on screen
/// holds: one tick of the reheated layout, the pill itself pinned.
const ENTRY_HELD_TOLERANCE_PX = 6;
/// How far from the middle a collection entering the old way first stands:
/// another collection's place at least, two collision radii apart.
const ENTRY_AWAY_FROM_CENTRE_PX = 24;

/** Opens the next collection by the audit route's switch, as the sidebar or
 *  ⌘⌥↓ does, and reads where its pill was drawn in the first frame and at
 *  rest, in the canvas's CSS pixels. */
async function openNextCollection(page, name) {
  await page.evaluate(() => {
    window.__MINE_GRAPH_LABEL_FIRST__ = {};
  });
  await page.locator("[data-graph-audit-next-collection]").click();
  await page.waitForSelector(`[data-graph-view][data-graph-snapshot-route="${name}"]`);
  await page.waitForFunction((label) => window.__MINE_GRAPH_LABEL_FIRST__?.[label] !== undefined, name, { timeout: 3_000 });
  const first = await page.evaluate((label) => window.__MINE_GRAPH_LABEL_FIRST__[label], name);
  await waitForCanvasAtRest(page);
  const rest = (await paintedLabels(page))[name];
  return { first, rest };
}

async function verifyCollectionEntry(page) {
  // SPEC_GRAPH_VIEW.md, «Rearranging Around An Opened Collection», ВК1–ВК8
  // (user's decision of 25.11.2026). A collection the graph on screen holds
  // is pinned where it stands and the camera glides to it; one it does not
  // hold stands in the middle of the frame from the first frame; with the
  // way before the decision it enters where the layout puts it and the
  // camera glides there.
  await waitForCanvasAtRest(page);
  const origin = await canvasOrigin(page);
  const centre = { x: origin.width / 2, y: origin.height / 2 };
  const fromCentre = (point) => Math.hypot(point.x - centre.x, point.y - centre.y);
  const round = (value) => Number(value.toFixed(2));

  // Everything holds Design.
  const designBefore = (await paintedLabels(page)).Design;
  if (!designBefore) throw new Error("The Design pill was not painted in Everything");
  const design = await openNextCollection(page, "Design");
  const designHeld = Math.hypot(design.first.x - designBefore.x, design.first.y - designBefore.y);
  if (designHeld > ENTRY_HELD_TOLERANCE_PX || fromCentre(design.rest) > ENTRY_CENTRE_TOLERANCE_PX) {
    throw new Error(`A collection the graph on screen holds must stay where it stands and the camera glide to it: ${JSON.stringify({ designBefore, design, centre })}`);
  }

  // Design's graph holds its members, not Typography.
  const typography = await openNextCollection(page, "Typography");
  if (fromCentre(typography.first) > ENTRY_CENTRE_TOLERANCE_PX || fromCentre(typography.rest) > ENTRY_CENTRE_TOLERANCE_PX) {
    throw new Error(`A collection the graph on screen does not hold must stand in the middle of the frame from the first frame: ${JSON.stringify({ typography, centre })}`);
  }

  // The way before the decision: Typography's graph does not hold Research.
  await page.locator("[data-graph-audit-collection-entry]").click();
  await page.waitForSelector('[data-graph-audit-collection-entry="pan"]');
  const research = await openNextCollection(page, "Research");
  if (fromCentre(research.first) < ENTRY_AWAY_FROM_CENTRE_PX || fromCentre(research.rest) > ENTRY_CENTRE_TOLERANCE_PX) {
    throw new Error(`With Pan to it a collection must enter where the layout puts it and the camera glide to it: ${JSON.stringify({ research, centre })}`);
  }
  await page.locator("[data-graph-audit-collection-entry]").click();
  await page.waitForSelector('[data-graph-audit-collection-entry="center"]');

  await page.getByRole("button", { name: "Library audit" }).click();
  await page.waitForSelector('[data-graph-view][data-graph-snapshot-route="__library__"]');
  await waitForCanvasAtRest(page);
  return {
    heldDesignMovedPx: round(designHeld),
    heldDesignRestFromCentrePx: round(fromCentre(design.rest)),
    enteringFirstFromCentrePx: round(fromCentre(typography.first)),
    panFirstFromCentrePx: round(fromCentre(research.first)),
    panRestFromCentrePx: round(fromCentre(research.rest)),
  };
}

/// How far the free nodes' centre of mass may move against the pinned
/// collection between rest before a drag of the pill and rest after it: the
/// 18 px SPEC_GRAPH_VIEW.md measures once the force follows the anchor.
const FOCUS_DRAG_MAX_DRIFT_PX = 18;
/// Where the hand takes the pill, in CSS pixels.
const FOCUS_DRAG_BY = { x: 150, y: 90 };

/** The centre of mass of the pictures the canvas drew in its latest frame,
 *  in the canvas's CSS pixels. */
async function pictureCentre(page) {
  return page.evaluate(() => {
    const { images } = window.__MINE_GRAPH_FRAME__;
    let x = 0;
    let y = 0;
    for (const [e, f, a, dx, dy, dw, dh] of images) {
      x += (e + a * (dx + dw / 2)) / devicePixelRatio;
      y += (f + a * (dy + dh / 2)) / devicePixelRatio;
    }
    return images.length > 0 ? { x: x / images.length, y: y / images.length, count: images.length } : null;
  });
}

async function verifyFocusDragKeepsLayout(page) {
  // SPEC_GRAPH_VIEW.md, «Rearranging Around An Opened Collection» (user's
  // decision of 25.11.2026): the hand moves the opened collection's pinned
  // pill, the centring force follows the pin, and the free nodes settle
  // around it instead of drifting toward the screen's edge.
  // The route's layout and its camera glide have run, not only begun: the
  // canvas drew past the glide's ticks and stopped.
  const framesBefore = await page.evaluate(() => window.__MINE_GRAPH_FRAME__.count);
  await page.getByRole("button", { name: "Collection audit" }).click();
  await page.waitForSelector('[data-graph-view][data-graph-snapshot-route="Design"]');
  await page.waitForFunction((count) => window.__MINE_GRAPH_FRAME__.count > count + 18, framesBefore);
  await waitForCanvasAtRest(page);
  const origin = await canvasOrigin(page);
  const pillBefore = (await paintedLabels(page)).Design;
  const centreBefore = await pictureCentre(page);
  if (!pillBefore || !centreBefore) throw new Error("The Design route drew no pill or no pictures");

  await page.mouse.move(origin.x + pillBefore.x, origin.y + pillBefore.y, { steps: 4 });
  await page.mouse.down();
  await page.mouse.move(
    origin.x + pillBefore.x + FOCUS_DRAG_BY.x,
    origin.y + pillBefore.y + FOCUS_DRAG_BY.y,
    { steps: 15 },
  );
  await page.mouse.up();
  // Released, the layout settles around the pill for its alpha's length.
  await page.waitForTimeout(1_000);
  await waitForCanvasAtRest(page);
  const pillAfter = (await paintedLabels(page)).Design;
  const centreAfter = await pictureCentre(page);
  const pillMoved = Math.hypot(pillAfter.x - pillBefore.x, pillAfter.y - pillBefore.y);
  const drift = Math.hypot(
    (centreAfter.x - pillAfter.x) - (centreBefore.x - pillBefore.x),
    (centreAfter.y - pillAfter.y) - (centreBefore.y - pillBefore.y),
  );
  const report = { pillBefore, pillAfter, centreBefore, centreAfter, pillMoved, drift };
  if (pillMoved < Math.hypot(FOCUS_DRAG_BY.x, FOCUS_DRAG_BY.y) / 2) {
    throw new Error(`The hand must move the opened collection's pill: ${JSON.stringify(report)}`);
  }
  if (drift > FOCUS_DRAG_MAX_DRIFT_PX) {
    throw new Error(`After the opened collection is dragged its nodes must settle around it, not drift: ${JSON.stringify(report)}`);
  }

  await page.getByRole("button", { name: "Library audit" }).click();
  await page.waitForSelector('[data-graph-view][data-graph-snapshot-route="__library__"]');
  await waitForCanvasAtRest(page);
  return { pillMovedPx: Number(pillMoved.toFixed(2)), driftPx: Number(drift.toFixed(2)) };
}

async function runTheme(browser, theme) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.addInitScript(() => {
    window.__MINE_GRAPH_LINK_PAINT__ = {
      curvedLinks: 0,
      dashedLinks: 0,
    };
    // Where each collection pill was last painted, in canvas CSS pixels: the
    // label is drawn at the pill's centre.
    window.__MINE_GRAPH_LABELS__ = {};
    // Where each label was first painted: a renamed pill's first frame.
    window.__MINE_GRAPH_LABEL_FIRST__ = {};
    // The graph canvas's latest frame: where each picture was drawn and how
    // many dashed line groups, and how many frames it has drawn in all.
    window.__MINE_GRAPH_FRAME__ = { count: 0, images: [], dashed: 0, seen: -1, seenAt: 0 };
    const onGraphCanvas = (context) => context.canvas instanceof HTMLCanvasElement
      && context.canvas.closest("[data-graph-view]") !== null;
    const originalClearRect = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (onGraphCanvas(this)) {
        const frame = window.__MINE_GRAPH_FRAME__;
        frame.count += 1;
        frame.images = [];
        frame.dashed = 0;
      }
      return originalClearRect.apply(this, args);
    };
    const originalFrameDrawImage = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (image, ...args) {
      if (onGraphCanvas(this)) {
        const transform = this.getTransform();
        window.__MINE_GRAPH_FRAME__.images.push(
          [transform.e, transform.f, transform.a, ...args].map((value) => Number(value.toFixed(3))),
        );
      }
      return originalFrameDrawImage.call(this, image, ...args);
    };
    const originalFillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      if (this.canvas instanceof HTMLCanvasElement && this.canvas.closest("[data-graph-view]")) {
        const transform = this.getTransform();
        const at = {
          x: transform.e / devicePixelRatio,
          y: transform.f / devicePixelRatio,
        };
        window.__MINE_GRAPH_LABELS__[text] = at;
        window.__MINE_GRAPH_LABEL_FIRST__[text] ??= at;
      }
      return originalFillText.call(this, text, ...args);
    };
    const originalQuadraticCurveTo = CanvasRenderingContext2D.prototype.quadraticCurveTo;
    CanvasRenderingContext2D.prototype.quadraticCurveTo = function (...args) {
      window.__MINE_GRAPH_LINK_PAINT__.curvedLinks += 1;
      return originalQuadraticCurveTo.apply(this, args);
    };
    const originalSetLineDash = CanvasRenderingContext2D.prototype.setLineDash;
    CanvasRenderingContext2D.prototype.setLineDash = function (segments) {
      if (segments.some((segment) => segment > 0)) {
        window.__MINE_GRAPH_LINK_PAINT__.dashedLinks += 1;
        if (onGraphCanvas(this)) window.__MINE_GRAPH_FRAME__.dashed += 1;
      }
      return originalSetLineDash.call(this, segments);
    };
  });
  const imageRequests = new Set();
  const consoleErrors = [];
  page.on("request", (request) => {
    if (request.resourceType() === "image") imageRequests.add(request.url());
  });
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });

  const startedAt = performance.now();
  await page.goto(`${AUDIT_URL}?theme=${theme}`, { waitUntil: "domcontentloaded" });
  await waitForGraphPaint(page, true);
  const firstPaintMs = performance.now() - startedAt;
  if (firstPaintMs > FIRST_PAINT_BUDGET_MS) {
    throw new Error(`${theme}: first graph paint ${firstPaintMs.toFixed(1)}ms exceeds ${FIRST_PAINT_BUDGET_MS}ms`);
  }
  const firstPaintRatio = await assertNonblank(page, `${theme} first paint`);
  const semanticLinkPaint = await assertSemanticLinkPaint(page, `${theme} first paint`);
  await assertRemovedGraphControls(page, `${theme} desktop`);
  await assertControlsFit(page, `${theme} desktop`);
  await installFrameProbe(page);
  const hoverChangedRatio = theme === "dark"
    ? await verifyElementHoverOutline(page)
    : null;
  const collectionHoverDimming = theme === "dark"
    ? await verifyCollectionHoverDimming(page)
    : null;
  const linkSwitch = theme === "dark"
    ? await verifyLinkSwitchKeepsLayout(page)
    : null;
  const collectionRename = theme === "dark"
    ? await verifyCollectionMenuAndRename(page)
    : null;
  const collectionEntry = theme === "dark"
    ? await verifyCollectionEntry(page)
    : null;
  const focusDrag = theme === "dark"
    ? await verifyFocusDragKeepsLayout(page)
    : null;

  const canvas = page.locator("[data-graph-view] canvas").first();
  await canvas.evaluate((node) => node.setAttribute("data-audit-canvas-identity", "preserve"));
  await page.getByRole("button", { name: "Collection audit" }).click();
  await page.waitForFunction(() => window.__MINE_GRAPH_AUDIT__?.lastScope?.kind === "current_route");
  await page.waitForSelector('[data-graph-view][data-graph-snapshot-route="Design"]');
  await waitForGraphPaint(page);
  if (await canvas.getAttribute("data-audit-canvas-identity") !== "preserve") {
    throw new Error(`${theme}: route switch remounted the graph canvas`);
  }
  const routePaintRatio = await assertNonblank(page, `${theme} route switch`);

  await page.setViewportSize({ width: 520, height: 760 });
  await page.waitForFunction(() => {
    const canvasNode = document.querySelector("[data-graph-view] canvas");
    if (!(canvasNode instanceof HTMLCanvasElement)) return false;
    const rect = canvasNode.getBoundingClientRect();
    return Math.abs(rect.width - 520) <= 2 && Math.abs(rect.height - 760) <= 2;
  });
  if (await canvas.getAttribute("data-audit-canvas-identity") !== "preserve") {
    throw new Error(`${theme}: resize remounted the graph canvas`);
  }
  await waitForGraphPaint(page);
  await assertControlsFit(page, `${theme} narrow`);
  const narrowPaintRatio = await assertNonblank(page, `${theme} narrow`);

  await page.getByRole("button", { name: "Library audit" }).click();
  await page.waitForFunction(() => window.__MINE_GRAPH_AUDIT__?.lastScope?.kind === "library");
  await page.waitForSelector('[data-graph-view][data-graph-snapshot-route="__library__"]');
  await waitForGraphPaint(page);
  await assertRemovedGraphControls(page, `${theme} library`);

  const interaction = await exerciseZoomAndPan(page);
  if (interaction.frameCount > 5 && interaction.p95FrameMs > MAX_P95_FRAME_MS) {
    throw new Error(`${theme}: p95 frame ${interaction.p95FrameMs.toFixed(1)}ms exceeds ${MAX_P95_FRAME_MS}ms`);
  }
  if (interaction.maxLongTaskMs > MAX_LONG_TASK_MS) {
    throw new Error(`${theme}: long task ${interaction.maxLongTaskMs.toFixed(1)}ms exceeds ${MAX_LONG_TASK_MS}ms`);
  }

  if (imageRequests.size > MAX_UNIQUE_IMAGE_REQUESTS) {
    throw new Error(`${theme}: ${imageRequests.size} unique image requests exceeds ${MAX_UNIQUE_IMAGE_REQUESTS}`);
  }
  // The graph's libraries take no nonce: their `<style>` is refused in the
  // app too, and their rules stand in `global.css` (ARCHITECTURE.md, 078).
  const byDesign = refusedByDesignHashes();
  const relevantErrors = consoleErrors.filter((message) => !message.includes("favicon") && !isRefusedByDesign(message, byDesign));
  if (relevantErrors.length > 0) {
    throw new Error(`${theme}: browser console errors:\n${relevantErrors.join("\n")}`);
  }

  await page.close();
  return {
    theme,
    firstPaintMs: Number(firstPaintMs.toFixed(1)),
    firstPaintRatio: Number(firstPaintRatio.toFixed(5)),
    routePaintRatio: Number(routePaintRatio.toFixed(5)),
    narrowPaintRatio: Number(narrowPaintRatio.toFixed(5)),
    uniqueImageRequests: imageRequests.size,
    semanticLinkPaint,
    hoverChangedRatio,
    collectionHoverDimming,
    linkSwitch,
    collectionRename,
    collectionEntry,
    focusDrag,
    ...interaction,
  };
}

/** The route's pictures are the public folder's, as src/main.tsx maps them
 *  for the dev route (installAuditTauriMocks). */
function graphAssetAddress(path) {
  if (path.startsWith("/feed-scroll-audit/")) return path;
  const match = path.match(/\/graph-audit\/thumbs\/graph-element-(\d+)(?:\.(?:micro|zoom|preview-\d+))?\.jpg$/);
  return match ? `/feed-scroll-audit/audit-${Number(match[1]) % 6}.svg` : null;
}

const served = GIVEN_AUDIT_URL ? null : await serveProductionPage({
  name: "graph-audit",
  route: AUDIT_ROUTE,
  entry: routeEntry({
    module: "/src/dev/GraphAuditRoute.tsx",
    name: "GraphAuditRoute",
    assetAddress: graphAssetAddress,
    setup: `import { GRAPH_CONTEXT_OPACITY } from "/src/lib/colorLaw.ts";
      window.__MINE_GRAPH_CONTEXT_OPACITY__ = GRAPH_CONTEXT_OPACITY;`,
  }),
});
if (served) AUDIT_URL = served.url;
let browser;
try {
  await assertDevServerReady();
  browser = await chromium.launch({ headless: true });
  const results = [];
  for (const theme of ["dark", "light"]) {
    results.push(await runTheme(browser, theme));
  }
  console.log(JSON.stringify({ ok: true, url: AUDIT_URL, results }, null, 2));
} finally {
  await browser?.close();
  await served?.close();
}
