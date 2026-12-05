// Word widths of one element's name, title and preview, measured on any 2D canvas.
//
// The font-metrics worker measures on an OffscreenCanvas; when the worker
// cannot start or stops answering, the page measures on its own canvas with
// the same code, so an element's height never depends on which one measured it.
//
// See SPEC_GRID.md for the pipeline rationale.

import type { WorkerElementInput, WordWidths } from "../types/fontMetrics";
import { FONT_METRICS_PREVIEW_MAX_CHARS } from "../types/fontMetrics";
import { splitWords } from "./lineUnits";

/** The part of a 2D canvas context measurement needs. */
export interface TextMeasurer {
  font: string;
  measureText(text: string): { width: number };
}

function previewSlice(text: string): string {
  return text.length > FONT_METRICS_PREVIEW_MAX_CHARS
    ? text.slice(0, FONT_METRICS_PREVIEW_MAX_CHARS)
    : text;
}

function measureWords(measurer: TextMeasurer, words: string[]): number[] {
  const widths = new Array<number>(words.length);
  for (let i = 0; i < words.length; i += 1) {
    widths[i] = measurer.measureText(words[i]!).width;
  }
  return widths;
}

export function computeWordWidths(
  measurer: TextMeasurer,
  element: WorkerElementInput,
  titleFontSpec: string,
  previewFontSpec: string,
): WordWidths {
  const title = splitWords(element.title);
  const name = splitWords(element.name);
  const headingAfterName = splitWords(element.headingAfterName);
  const preview = splitWords(previewSlice(element.body));
  const previewAfterName = splitWords(previewSlice(element.previewAfterName));

  // Title measurement pass (title font spec): the title, the name and the
  // heading under the name.
  measurer.font = titleFontSpec;
  const titleWidths = measureWords(measurer, title.words);
  const nameWidths = measureWords(measurer, name.words);
  const headingAfterNameWidths = measureWords(measurer, headingAfterName.words);
  const titleSpace = measurer.measureText(" ").width;

  // Preview measurement pass (preview font spec)
  measurer.font = previewFontSpec;
  const previewWidths = measureWords(measurer, preview.words);
  const previewAfterNameWidths = measureWords(measurer, previewAfterName.words);
  const previewSpace = measurer.measureText(" ").width;

  return {
    title: titleWidths,
    preview: previewWidths,
    titleSpace,
    previewSpace,
    titleNoSpaceBefore: title.noSpaceBefore,
    previewNoSpaceBefore: preview.noSpaceBefore,
    name: nameWidths,
    nameNoSpaceBefore: name.noSpaceBefore,
    headingAfterName: headingAfterNameWidths,
    headingAfterNameNoSpaceBefore: headingAfterName.noSpaceBefore,
    previewAfterName: previewAfterNameWidths,
    previewAfterNameNoSpaceBefore: previewAfterName.noSpaceBefore,
  };
}
