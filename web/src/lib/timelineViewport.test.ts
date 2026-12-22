import { describe, expect, it } from "vitest";
import {
  clampViewport,
  clientXToTime,
  computeMaxZoom,
  computeRulerTicks,
  formatRulerTime,
  normalizePeaks,
  panByViewportFraction,
  timeToViewportX,
  zoomAtAnchor,
} from "./timelineViewport";

describe("timelineViewport", () => {
  it("computes bounded max zoom from duration", () => {
    expect(computeMaxZoom(10)).toBe(20);
    expect(computeMaxZoom(120)).toBe(60);
    expect(computeMaxZoom(1000)).toBe(200);
  });

  it("clamps zoom and startRatio within valid range", () => {
    expect(clampViewport({ zoom: 0.2, startRatio: -1 }, 50)).toEqual({
      zoom: 1,
      startRatio: 0,
    });
    expect(clampViewport({ zoom: 100, startRatio: 0.99 }, 50)).toEqual({
      zoom: 50,
      startRatio: 0.98,
    });
    expect(clampViewport({ zoom: 4, startRatio: 0.9 }, 50)).toEqual({
      zoom: 4,
      startRatio: 0.75,
    });
  });

  it("keeps the anchor timestamp pinned under the cursor when zooming", () => {
    const start = { zoom: 2, startRatio: 0.2 };
    const anchorFraction = 0.35;
    const beforeAnchorRatio = start.startRatio + anchorFraction / start.zoom;

    const zoomed = zoomAtAnchor(start, 6, anchorFraction, 40);
    const afterAnchorRatio = zoomed.startRatio + anchorFraction / zoomed.zoom;

    expect(zoomed.zoom).toBe(6);
    expect(afterAnchorRatio).toBeCloseTo(beforeAnchorRatio, 8);
  });

  it("clamps zoomAtAnchor at edges cleanly", () => {
    const atEnd = zoomAtAnchor({ zoom: 1, startRatio: 0 }, 4, 1, 20);
    expect(atEnd).toEqual({ zoom: 4, startRatio: 0.75 });

    const out = zoomAtAnchor({ zoom: 4, startRatio: 0.5 }, 0.5, 0.5, 20);
    expect(out).toEqual({ zoom: 1, startRatio: 0 });
  });

  it("pans by viewport fraction and clamps at ends", () => {
    const panned = panByViewportFraction({ zoom: 4, startRatio: 0.25 }, 0.5);
    expect(panned.startRatio).toBeCloseTo(0.375, 8);

    expect(panByViewportFraction({ zoom: 4, startRatio: 0.6 }, 1).startRatio).toBe(
      0.75,
    );
    expect(
      panByViewportFraction({ zoom: 4, startRatio: 0.05 }, -1).startRatio,
    ).toBe(0);
  });

  it("converts clientX <-> time consistently while zoomed", () => {
    const viewport = { zoom: 4, startRatio: 0.25 };
    const containerLeft = 100;
    const trackOffset = 36;
    const usableWidth = 800;
    const duration = 200;

    // Middle of viewport: startRatio 0.25 + 0.5 / 4 = 0.375 -> 75s
    const midClientX = containerLeft + trackOffset + usableWidth * 0.5;
    const time = clientXToTime(
      midClientX,
      containerLeft,
      trackOffset,
      usableWidth,
      duration,
      viewport,
    );
    expect(time).toBeCloseTo(75, 6);
    expect(timeToViewportX(75, duration, usableWidth, viewport)).toBeCloseTo(
      400,
      6,
    );
    expect(timeToViewportX(0, duration, usableWidth, viewport)).toBeLessThan(0);
  });

  it("normalizes peaks in a single pass without spread limits", () => {
    expect(normalizePeaks([]).length).toBe(0);
    expect(Array.from(normalizePeaks([0, 0, 0]))).toEqual([0, 0, 0]);

    const normalized = normalizePeaks([0, 25, 100]);
    expect(normalized).toBeInstanceOf(Float32Array);
    expect(normalized[0]).toBe(0);
    expect(normalized[1]).toBeCloseTo(Math.pow(0.25, 0.72), 5);
    expect(normalized[2]).toBeCloseTo(1, 5);
  });

  it("formats ruler times with optional sub-second precision and hours", () => {
    expect(formatRulerTime(0, false)).toBe("0:00");
    expect(formatRulerTime(65.4, false)).toBe("1:05");
    expect(formatRulerTime(65.4, true)).toBe("1:05.4");
    expect(formatRulerTime(3661.2, false)).toBe("1:01:01");
    expect(formatRulerTime(3661.2, true)).toBe("1:01:01.2");
  });

  it("computes adaptive ruler ticks including sub-second labels at high zoom", () => {
    const overviewTicks = computeRulerTicks(120, 800, {
      zoom: 1,
      startRatio: 0,
    });
    const overviewMajors = overviewTicks.filter((t) => t.major);
    expect(overviewMajors.length).toBeGreaterThanOrEqual(4);
    expect(overviewMajors[0].label).toBe("0:00");
    expect(overviewMajors[0].label.includes(".")).toBe(false);

    const detailTicks = computeRulerTicks(120, 800, {
      zoom: 40,
      startRatio: 0.25,
    });
    const detailMajors = detailTicks.filter((t) => t.major);
    expect(detailMajors.length).toBeGreaterThanOrEqual(3);
    expect(detailMajors.some((t) => t.label.includes("."))).toBe(true);
    expect(detailTicks.every((t) => t.ratio >= 0 && t.ratio <= 1)).toBe(true);
  });
});
