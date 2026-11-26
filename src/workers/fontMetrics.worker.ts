/// <reference lib="webworker" />

// Font-metrics Web Worker.
// Receives batches of elements (title + body text) and returns word widths
// computed via OffscreenCanvas measureText. The system font needs no loading;
// a font file (Departure Mono) is registered once via the FontFace API at init
// time from an ArrayBuffer shipped from the main thread.
//
// See SPEC_GRID.md for the pipeline rationale.

import type {
  WorkerInMessage,
  WorkerOutMessage,
  WorkerElementInput,
  WorkerElementResult,
} from "../types/fontMetrics";
import { computeWordWidths } from "../lib/wordWidths";

declare const self: DedicatedWorkerGlobalScope;

const PROGRESS_CHUNK = 500;

let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;
let fontReady = false;

function ensureContext(): OffscreenCanvasRenderingContext2D {
  if (!canvas) {
    canvas = new OffscreenCanvas(1, 1);
  }
  if (!ctx) {
    const got = canvas.getContext("2d");
    if (!got) throw new Error("OffscreenCanvas 2d context unavailable");
    ctx = got;
  }
  return ctx;
}

async function loadFont(family: string, buffer: ArrayBuffer): Promise<void> {
  // FontFaceSet is available on WorkerGlobalScope in modern browsers
  // (Chrome 77+, Safari 15.4+, Firefox 100+).
  const globalFonts = (self as unknown as { fonts?: FontFaceSet }).fonts;
  if (!globalFonts) {
    throw new Error("FontFaceSet not available in worker context");
  }
  const face = new FontFace(family, buffer);
  await face.load();
  globalFonts.add(face);
  fontReady = true;
}

function postResult(message: WorkerOutMessage): void {
  self.postMessage(message);
}

function postError(requestId: number, message: string): void {
  postResult({ type: "error", requestId, message });
}

async function handleInit(
  requestId: number,
  font: { family: string; buffer: ArrayBuffer } | null,
): Promise<void> {
  try {
    ensureContext();
    if (font) {
      await loadFont(font.family, font.buffer);
    } else {
      fontReady = true;
    }
    postResult({ type: "ready", requestId });
  } catch (err) {
    postError(requestId, err instanceof Error ? err.message : String(err));
  }
}

function handleCompute(
  requestId: number,
  elements: WorkerElementInput[],
  fontHash: string,
  titleFontSpec: string,
  previewFontSpec: string,
): void {
  try {
    const ctxLocal = ensureContext();
    if (!fontReady) {
      postError(requestId, "Font not yet loaded — send init first");
      return;
    }

    const results: WorkerElementResult[] = new Array(elements.length);
    for (let i = 0; i < elements.length; i += 1) {
      results[i] = {
        id: elements[i]!.id,
        widths: computeWordWidths(
          ctxLocal,
          elements[i]!,
          titleFontSpec,
          previewFontSpec,
        ),
      };
      if ((i + 1) % PROGRESS_CHUNK === 0) {
        postResult({ type: "progress", requestId, done: i + 1, total: elements.length });
      }
    }

    postResult({ type: "result", requestId, results, fontHash });
  } catch (err) {
    postError(requestId, err instanceof Error ? err.message : String(err));
  }
}

self.addEventListener("message", (event: MessageEvent<WorkerInMessage>) => {
  const msg = event.data;
  switch (msg.type) {
    case "init":
      void handleInit(msg.requestId, msg.font);
      break;
    case "compute":
      handleCompute(
        msg.requestId,
        msg.elements,
        msg.fontHash,
        msg.titleFontSpec,
        msg.previewFontSpec,
      );
      break;
    default: {
      // Exhaustiveness check
      const _never: never = msg;
      void _never;
    }
  }
});
