// Types for the font-metrics precomputation pipeline.
// See SPEC_GRID.md for the full design rationale.

/**
 * Font identity — a string that changes whenever anything affecting
 * measureText output changes (the face the spec resolves to, font size, font
 * weight).
 * When the hash changes, all cached word widths are considered stale.
 */
export type FontHash = string;

/**
 * Maximum preview text slice measured by the font-metrics worker.
 * Must stay shared with the main-thread cache identity: changes outside this
 * prefix do not affect word widths and must not invalidate the metrics cache.
 */
export const FONT_METRICS_PREVIEW_MAX_CHARS = 480;

/**
 * Per-element word widths, in pixels, computed via Canvas measureText.
 * These are pure font metrics — they don't depend on columnWidth.
 * Word-wrap at any columnWidth is a pure function of these widths.
 *
 * Title and preview are measured with their own font specs (in our element
 * template both are regular text-sm; the title differs by color alone), so
 * each keeps its own space width and word wrap reads the matching one.
 */
export interface WordWidths {
  /** Pixel widths of each word in the element's title (measured with title font) */
  title: number[];
  /** Pixel widths of each word in the preview (measured with preview font) */
  preview: number[];
  /** Pixel width of a space character in the title font */
  titleSpace: number;
  /** Pixel width of a space character in the preview font */
  previewSpace: number;
  /**
   * Per title word: it follows the previous word with no space between them,
   * as CJK characters do. A line may still break before it.
   */
  titleNoSpaceBefore: boolean[];
  /** Per preview word, as `titleNoSpaceBefore`. */
  previewNoSpaceBefore: boolean[];
  /** The element's file name, in the title font: the first line when the
   *  feed shows names (SPEC_FEED_DISPLAY.md, Д32). */
  name: number[];
  nameNoSpaceBefore: boolean[];
  /** The heading as shown under the name, its repeat of the name cut off
   *  (SPEC_ELEMENT_UNIFIED.md, Е17), in the title font. */
  headingAfterName: number[];
  headingAfterNameNoSpaceBefore: boolean[];
  /** The text as shown under the name, its repeat of the name cut off, in
   *  the preview font. */
  previewAfterName: number[];
  previewAfterNameNoSpaceBefore: boolean[];
}

/**
 * IndexedDB record: word widths for one element at a specific font hash.
 * Stored by a generation-aware cache key. The key includes element id, font hash
 * and the measured text fingerprint so same-id text edits cannot reuse stale
 * metrics.
 */
export interface CachedWordWidths {
  cacheKey: string;
  elementId: number;
  fontHash: FontHash;
  textHash: string;
  widths: WordWidths;
}

/**
 * Main-thread cache identity for one element. The worker still correlates results
 * by element id; IndexedDB persistence uses cacheKey.
 */
export interface FontMetricsCacheIdentity {
  elementId: number;
  fontHash: FontHash;
  textHash: string;
  cacheKey: string;
  title: string;
  preview: string;
  name: string;
  headingAfterName: string;
  previewAfterName: string;
}

/** Input data the worker needs for each element — only text fields. */
export interface WorkerElementInput {
  id: number;
  title: string;
  body: string;
  /** The file name, in the title font. */
  name: string;
  /** The heading after the name, in the title font. */
  headingAfterName: string;
  /** The text after the name, in the preview font, sliced as `body`. */
  previewAfterName: string;
}

/** Output the worker produces per element. */
export interface WorkerElementResult {
  id: number;
  widths: WordWidths;
}

// ─── Worker message protocol ────────────────────────────────────────────────

/** Main → worker */
export type WorkerInMessage =
  | {
      /** Prepare the worker. Sent once on startup. `font` is a file to
       *  register in the worker's FontFaceSet first (Departure Mono); the
       *  system font needs none and comes as `null`. */
      type: "init";
      requestId: number;
      font: { family: string; buffer: ArrayBuffer } | null;
    }
  | {
      /** Compute word widths for a batch of elements. */
      type: "compute";
      requestId: number;
      elements: WorkerElementInput[];
      fontHash: FontHash;
      /** Font spec used to measure titles (e.g., "400 12px system-ui, ..."). */
      titleFontSpec: string;
      /** Font spec used to measure preview (e.g., "400 12px system-ui, ..."). */
      previewFontSpec: string;
    };

/** Worker → main */
export type WorkerOutMessage =
  | {
      /** Acknowledgement of init. Worker is ready to accept compute messages. */
      type: "ready";
      requestId: number;
    }
  | {
      /** Progress during a compute batch. Sent every 500 elements. */
      type: "progress";
      requestId: number;
      done: number;
      total: number;
    }
  | {
      /** Final batch result. All elements measured. */
      type: "result";
      requestId: number;
      results: WorkerElementResult[];
      fontHash: FontHash;
    }
  | {
      /** Worker encountered an error. The correlated request rejects. */
      type: "error";
      requestId: number;
      message: string;
    };
