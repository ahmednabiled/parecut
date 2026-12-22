export interface TimelineViewport {
  zoom: number;
  startRatio: number;
}

export interface RulerTick {
  time: number;
  ratio: number;
  label: string;
  major: boolean;
}

const MAJOR_STEPS = [
  0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600,
];
const TARGET_MAJOR_SPACING_PX = 95;
const EPSILON = 1e-6;

export function computeMaxZoom(duration: number): number {
  return Math.max(20, Math.min(200, Math.ceil(Math.max(1, duration) / 2)));
}

export function clampViewport(
  viewport: TimelineViewport,
  maxZoom: number,
): TimelineViewport {
  const safeMax = Math.max(1, Number.isFinite(maxZoom) ? maxZoom : 20);
  const zoom = Number.isFinite(viewport.zoom)
    ? Math.min(safeMax, Math.max(1, viewport.zoom))
    : 1;
  const maxStart = Math.max(0, 1 - 1 / zoom);
  const startRatio = Number.isFinite(viewport.startRatio)
    ? Math.min(maxStart, Math.max(0, viewport.startRatio))
    : 0;
  return { zoom, startRatio };
}

export function zoomAtAnchor(
  viewport: TimelineViewport,
  nextZoom: number,
  anchorFraction: number,
  maxZoom: number,
): TimelineViewport {
  const current = clampViewport(viewport, maxZoom);
  const safeMax = Math.max(1, Number.isFinite(maxZoom) ? maxZoom : 20);
  const safeAnchor = Number.isFinite(anchorFraction)
    ? Math.min(1, Math.max(0, anchorFraction))
    : 0.5;
  const targetZoom = Number.isFinite(nextZoom)
    ? Math.min(safeMax, Math.max(1, nextZoom))
    : current.zoom;
  const anchorRatio = current.startRatio + safeAnchor / current.zoom;
  const nextStart = anchorRatio - safeAnchor / targetZoom;
  return clampViewport({ zoom: targetZoom, startRatio: nextStart }, safeMax);
}

export function panByViewportFraction(
  viewport: TimelineViewport,
  deltaFraction: number,
): TimelineViewport {
  const zoom = Number.isFinite(viewport.zoom) ? Math.max(1, viewport.zoom) : 1;
  const maxStart = Math.max(0, 1 - 1 / zoom);
  const currentStart = Number.isFinite(viewport.startRatio)
    ? Math.min(maxStart, Math.max(0, viewport.startRatio))
    : 0;
  const safeDelta = Number.isFinite(deltaFraction) ? deltaFraction : 0;
  const startRatio = Math.min(
    maxStart,
    Math.max(0, currentStart + safeDelta / zoom),
  );
  return { zoom, startRatio };
}

export function clientXToTime(
  clientX: number,
  containerLeft: number,
  trackOffset: number,
  usableWidth: number,
  duration: number,
  viewport: TimelineViewport,
): number {
  const safeWidth = Math.max(1, usableWidth);
  const safeDuration = Math.max(0, duration);
  const localFraction = Math.min(
    1,
    Math.max(0, (clientX - containerLeft - trackOffset) / safeWidth),
  );
  const zoom = Math.max(1, viewport.zoom);
  const ratio = Math.min(1, Math.max(0, viewport.startRatio + localFraction / zoom));
  return ratio * safeDuration;
}

export function timeToViewportX(
  time: number,
  duration: number,
  usableWidth: number,
  viewport: TimelineViewport,
): number {
  if (duration <= 0) return 0;
  const ratio = Math.min(1, Math.max(0, time / duration));
  return (
    (ratio - viewport.startRatio) *
    Math.max(1, viewport.zoom) *
    Math.max(0, usableWidth)
  );
}

export function normalizePeaks(peaks: number[]): Float32Array {
  const count = peaks.length;
  if (count === 0) return new Float32Array(0);

  let max = 0;
  for (let index = 0; index < count; index += 1) {
    const value = peaks[index];
    if (value > max) max = value;
  }

  const out = new Float32Array(count);
  if (max <= EPSILON) return out;

  for (let index = 0; index < count; index += 1) {
    const raw = peaks[index];
    const clamped = raw <= 0 ? 0 : Math.min(1, raw / max);
    out[index] = Math.pow(clamped, 0.72);
  }
  return out;
}

export function formatRulerTime(seconds: number, subSecond: boolean): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const tenthsTotal = subSecond ? Math.round(safe * 10) : Math.round(safe) * 10;
  const whole = Math.floor(tenthsTotal / 10);
  const tenths = tenthsTotal % 10;

  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;

  const base =
    hours > 0
      ? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
      : `${minutes}:${String(secs).padStart(2, "0")}`;

  return subSecond ? `${base}.${tenths}` : base;
}

function chooseMajorStep(visibleDuration: number, usableWidth: number): number {
  const minStep =
    (visibleDuration * TARGET_MAJOR_SPACING_PX) / Math.max(1, usableWidth);
  for (const step of MAJOR_STEPS) {
    if (step >= minStep - EPSILON) return step;
  }
  const largest = MAJOR_STEPS[MAJOR_STEPS.length - 1];
  return Math.ceil(minStep / largest) * largest;
}

function subdivisionsFor(majorStep: number): number {
  if (majorStep <= 0.25) return 2;
  if (majorStep < 1) return 2;
  if (majorStep === 1 || majorStep === 2) return 4;
  if (majorStep === 5) return 5;
  if (majorStep === 10 || majorStep === 30) return 2;
  if (majorStep === 15) return 3;
  return 4;
}

export function computeRulerTicks(
  duration: number,
  usableWidth: number,
  viewport: TimelineViewport,
): RulerTick[] {
  if (duration <= 0 || usableWidth <= 0) return [];
  const zoom = Math.max(1, viewport.zoom);
  const visibleDuration = duration / zoom;
  const startTime = viewport.startRatio * duration;
  const endTime = startTime + visibleDuration;

  const majorStep = chooseMajorStep(visibleDuration, usableWidth);
  const subdivisions = subdivisionsFor(majorStep);
  const minorStep = majorStep / subdivisions;
  const subSecond = majorStep < 1;

  const firstIndex = Math.max(0, Math.floor(startTime / minorStep));
  const lastIndex = Math.ceil(endTime / minorStep);
  const ticks: RulerTick[] = [];

  for (let index = firstIndex; index <= lastIndex; index += 1) {
    const time = index * minorStep;
    if (time > duration + EPSILON) break;
    const clampedTime = Math.min(duration, time);
    const ratio = (clampedTime - startTime) / visibleDuration;
    if (ratio < -0.001 || ratio > 1.001) continue;
    const major = index % subdivisions === 0;
    ticks.push({
      time: clampedTime,
      ratio: Math.min(1, Math.max(0, ratio)),
      label: major ? formatRulerTime(clampedTime, subSecond) : "",
      major,
    });
  }

  return ticks;
}
