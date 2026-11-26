import type { FrontmatterType, ElementKind, LightElement } from "@/types";
import type { LayoutGenerationKey } from "@/lib/layoutGeneration";

export const ELEMENT_HEIGHT_DRIFT_SOFT_BUDGET_PX = 2;
export const ELEMENT_HEIGHT_DRIFT_HARD_BUDGET_PX = 8;

export type ElementHeightDriftStatus = "empty" | "ok" | "over-budget";

export interface ElementHeightDriftObservation {
  element: LightElement;
  measuredHeight: number;
  deterministicHeight: number;
  wordMetricsReady: boolean;
}

export interface ElementHeightDriftSample {
  elementId: number;
  slug: string;
  elementKind: ElementKind;
  frontmatterType: FrontmatterType;
  measuredHeight: number;
  deterministicHeight: number;
  deltaPx: number;
  absDeltaPx: number;
  wordMetricsReady: boolean;
}

export interface ElementHeightDriftSummary {
  count: number;
  meanAbsDeltaPx: number;
  p95AbsDeltaPx: number;
  maxAbsDeltaPx: number;
  maxPositiveDeltaPx: number;
  maxNegativeDeltaPx: number;
  softBudgetExceededCount: number;
  hardBudgetExceededCount: number;
}

export interface ElementHeightDriftReport extends ElementHeightDriftSummary {
  checkedAtMs: number;
  layoutGenerationKey: LayoutGenerationKey;
  columnWidth: number;
  status: ElementHeightDriftStatus;
  softBudgetPx: number;
  hardBudgetPx: number;
  exactSampleCount: number;
  fallbackSampleCount: number;
  byElementKind: Partial<Record<ElementKind, ElementHeightDriftSummary>>;
  byFrontmatterType: Partial<Record<FrontmatterType, ElementHeightDriftSummary>>;
  samples: ElementHeightDriftSample[];
}

const ELEMENT_KINDS: readonly ElementKind[] = ["article", "media", "channel"];
const FRONTMATTER_TYPES: readonly FrontmatterType[] = [
  "image",
  "article",
  "link",
  "video",
  "file",
  "channel",
];

function roundPixel(value: number): number {
  return Math.round(value * 100) / 100;
}

function emptySummary(): ElementHeightDriftSummary {
  return {
    count: 0,
    meanAbsDeltaPx: 0,
    p95AbsDeltaPx: 0,
    maxAbsDeltaPx: 0,
    maxPositiveDeltaPx: 0,
    maxNegativeDeltaPx: 0,
    softBudgetExceededCount: 0,
    hardBudgetExceededCount: 0,
  };
}

function summarize(samples: readonly ElementHeightDriftSample[]): ElementHeightDriftSummary {
  if (samples.length === 0) return emptySummary();

  const absDeltas = samples.map((sample) => sample.absDeltaPx).sort((a, b) => a - b);
  const p95Index = Math.min(
    absDeltas.length - 1,
    Math.ceil(absDeltas.length * 0.95) - 1,
  );

  let absSum = 0;
  let maxAbsDeltaPx = 0;
  let maxPositiveDeltaPx = Number.NEGATIVE_INFINITY;
  let maxNegativeDeltaPx = Number.POSITIVE_INFINITY;
  let softBudgetExceededCount = 0;
  let hardBudgetExceededCount = 0;

  for (const sample of samples) {
    absSum += sample.absDeltaPx;
    maxAbsDeltaPx = Math.max(maxAbsDeltaPx, sample.absDeltaPx);
    maxPositiveDeltaPx = Math.max(maxPositiveDeltaPx, sample.deltaPx);
    maxNegativeDeltaPx = Math.min(maxNegativeDeltaPx, sample.deltaPx);
    if (sample.absDeltaPx > ELEMENT_HEIGHT_DRIFT_SOFT_BUDGET_PX) {
      softBudgetExceededCount += 1;
    }
    if (sample.absDeltaPx > ELEMENT_HEIGHT_DRIFT_HARD_BUDGET_PX) {
      hardBudgetExceededCount += 1;
    }
  }

  return {
    count: samples.length,
    meanAbsDeltaPx: roundPixel(absSum / samples.length),
    p95AbsDeltaPx: roundPixel(absDeltas[p95Index] ?? 0),
    maxAbsDeltaPx: roundPixel(maxAbsDeltaPx),
    maxPositiveDeltaPx: roundPixel(maxPositiveDeltaPx),
    maxNegativeDeltaPx: roundPixel(maxNegativeDeltaPx),
    softBudgetExceededCount,
    hardBudgetExceededCount,
  };
}

function groupByElementKind(
  samples: readonly ElementHeightDriftSample[],
): Partial<Record<ElementKind, ElementHeightDriftSummary>> {
  const summaries: Partial<Record<ElementKind, ElementHeightDriftSummary>> = {};
  for (const kind of ELEMENT_KINDS) {
    const group = samples.filter((sample) => sample.elementKind === kind);
    if (group.length > 0) {
      summaries[kind] = summarize(group);
    }
  }
  return summaries;
}

function groupByFrontmatterType(
  samples: readonly ElementHeightDriftSample[],
): Partial<Record<FrontmatterType, ElementHeightDriftSummary>> {
  const summaries: Partial<Record<FrontmatterType, ElementHeightDriftSummary>> = {};
  for (const frontmatterType of FRONTMATTER_TYPES) {
    const group = samples.filter((sample) => sample.frontmatterType === frontmatterType);
    if (group.length > 0) {
      summaries[frontmatterType] = summarize(group);
    }
  }
  return summaries;
}

function statusForSummary(
  summary: ElementHeightDriftSummary,
  fallbackSampleCount: number,
): ElementHeightDriftStatus {
  if (summary.count === 0) return "empty";
  if (fallbackSampleCount > 0) return "over-budget";
  if (
    summary.hardBudgetExceededCount > 0 ||
    summary.p95AbsDeltaPx > ELEMENT_HEIGHT_DRIFT_SOFT_BUDGET_PX
  ) {
    return "over-budget";
  }
  return "ok";
}

export function createElementHeightDriftReport({
  layoutGenerationKey,
  columnWidth,
  observations,
  nowMs = performance.now(),
}: {
  layoutGenerationKey: LayoutGenerationKey;
  columnWidth: number;
  observations: readonly ElementHeightDriftObservation[];
  nowMs?: number;
}): ElementHeightDriftReport {
  const samples = observations.map((observation) => {
    const deltaPx = roundPixel(
      observation.deterministicHeight - observation.measuredHeight,
    );
    return {
      elementId: observation.element.id,
      slug: observation.element.slug,
      elementKind: observation.element.element_kind,
      frontmatterType: observation.element.frontmatter_type,
      measuredHeight: observation.measuredHeight,
      deterministicHeight: observation.deterministicHeight,
      deltaPx,
      absDeltaPx: Math.abs(deltaPx),
      wordMetricsReady: observation.wordMetricsReady,
    };
  });

  const summary = summarize(samples);
  const exactSampleCount = samples.filter((sample) => sample.wordMetricsReady).length;
  const fallbackSampleCount = samples.length - exactSampleCount;

  return {
    checkedAtMs: nowMs,
    layoutGenerationKey,
    columnWidth,
    status: statusForSummary(summary, fallbackSampleCount),
    softBudgetPx: ELEMENT_HEIGHT_DRIFT_SOFT_BUDGET_PX,
    hardBudgetPx: ELEMENT_HEIGHT_DRIFT_HARD_BUDGET_PX,
    exactSampleCount,
    fallbackSampleCount,
    byElementKind: groupByElementKind(samples),
    byFrontmatterType: groupByFrontmatterType(samples),
    samples,
    ...summary,
  };
}
