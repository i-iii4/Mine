import { describe, expect, it } from "vitest";
import type { LightElement } from "@/types";
import {
  ELEMENT_HEIGHT_DRIFT_HARD_BUDGET_PX,
  ELEMENT_HEIGHT_DRIFT_SOFT_BUDGET_PX,
  createElementHeightDriftReport,
} from "./elementHeightDrift";
import { lightElement } from "@/test/elements";

function element(id: number, overrides: Partial<LightElement> = {}): LightElement {
  return lightElement({
    id,
    slug: `element-${id}`,
    element_kind: "article",
    frontmatter_type: "article",
    title: `Element ${id}`,
    url: null,
    media_file: null,
    thumbnail: null,
    saved_at: "2026-01-01T00:00:00Z",
    width: null,
    height: null,
    author: null,
    body: `Body ${id}`,
    preview_text: null,
    first_image: null,
    media_urls: null,
    media_dimensions: null,
    preview_manifest: null,
    collections: [],
    feed_playback: null,
    ...overrides,
  });
}

describe("createElementHeightDriftReport", () => {
  it("returns an empty report without samples", () => {
    const report = createElementHeightDriftReport({
      layoutGenerationKey: "route|width=240",
      columnWidth: 240,
      observations: [],
      nowMs: 10,
    });

    expect(report.status).toBe("empty");
    expect(report.count).toBe(0);
    expect(report.checkedAtMs).toBe(10);
  });

  it("aggregates exact samples and keeps small drift within budget", () => {
    const report = createElementHeightDriftReport({
      layoutGenerationKey: "route|width=240",
      columnWidth: 240,
      observations: [
        {
          element: element(1),
          measuredHeight: 100,
          deterministicHeight: 101,
          wordMetricsReady: true,
        },
        {
          element: element(2, { element_kind: "media", frontmatter_type: "image" }),
          measuredHeight: 120,
          deterministicHeight: 119,
          wordMetricsReady: true,
        },
      ],
      nowMs: 20,
    });

    expect(report.status).toBe("ok");
    expect(report.count).toBe(2);
    expect(report.meanAbsDeltaPx).toBe(1);
    expect(report.p95AbsDeltaPx).toBe(1);
    expect(report.exactSampleCount).toBe(2);
    expect(report.fallbackSampleCount).toBe(0);
    expect(report.byElementKind.article?.count).toBe(1);
    expect(report.byElementKind.media?.count).toBe(1);
    expect(report.softBudgetPx).toBe(ELEMENT_HEIGHT_DRIFT_SOFT_BUDGET_PX);
    expect(report.hardBudgetPx).toBe(ELEMENT_HEIGHT_DRIFT_HARD_BUDGET_PX);
  });

  it("reports over-budget when deterministic height drifts beyond thresholds", () => {
    const report = createElementHeightDriftReport({
      layoutGenerationKey: "route|width=240",
      columnWidth: 240,
      observations: [
        {
          element: element(1),
          measuredHeight: 100,
          deterministicHeight: 101,
          wordMetricsReady: true,
        },
        {
          element: element(2),
          measuredHeight: 100,
          deterministicHeight: 103,
          wordMetricsReady: true,
        },
        {
          element: element(3),
          measuredHeight: 100,
          deterministicHeight: 109,
          wordMetricsReady: true,
        },
      ],
      nowMs: 30,
    });

    expect(report.status).toBe("over-budget");
    expect(report.maxAbsDeltaPx).toBe(9);
    expect(report.p95AbsDeltaPx).toBe(9);
    expect(report.softBudgetExceededCount).toBe(2);
    expect(report.hardBudgetExceededCount).toBe(1);
  });

  it("keeps fallback word metrics out of production-ready status", () => {
    const report = createElementHeightDriftReport({
      layoutGenerationKey: "route|width=240",
      columnWidth: 240,
      observations: [
        {
          element: element(1),
          measuredHeight: 100,
          deterministicHeight: 100,
          wordMetricsReady: false,
        },
      ],
      nowMs: 40,
    });

    expect(report.status).toBe("over-budget");
    expect(report.exactSampleCount).toBe(0);
    expect(report.fallbackSampleCount).toBe(1);
  });
});
