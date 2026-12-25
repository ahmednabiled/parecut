import { useQueries } from "@tanstack/react-query";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { formatMediaTime } from "../../lib/format";
import type { RealtimeStudioParams } from "../../lib/studioDsp";
import {
  clampViewport,
  clientXToTime,
  computeMaxZoom,
  computeRulerTicks,
  normalizePeaks,
  panByViewportFraction,
  timeToViewportX,
  zoomAtAnchor,
  type TimelineViewport,
} from "../../lib/timelineViewport";
import Icon from "../Icon";
import type { EditorTrack, ProcessingRun } from "./types";

interface TimelineProps {
  tracks: EditorTrack[];
  muted: Record<string, boolean>;
  onToggleMute: (id: string) => void;
  autoSolo: boolean;
  onToggleAutoSolo: () => void;
  selectedTrackId: string;
  onSelectTrack: (id: string) => void;
  onDeleteTrack: (id: string) => void;
  deletingTrackId?: string | null;
  duration: number;
  currentTime: number;
  getCurrentTime: () => number;
  onSeek: (time: number) => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
  levels?: { left: number; right: number };
  subscribeLevels?: (
    listener: (levels: { left: number; right: number }) => void,
  ) => () => void;
  processing: ProcessingRun[];
  studioParamsByTrack?: Record<string, RealtimeStudioParams>;
  onMergeTracks?: (trackIds: string[], label: string) => Promise<void>;
  onAuditionMergeTracks?: (trackIds: string[]) => void;
  merging?: boolean;
  mergeError?: string | null;
}

interface PeaksResponse {
  peaks: number[];
}

const TRACK_OFFSET = 36;
const WAVEFORM_HEIGHT = 40;
const SELECTION_COLOR = "#8ec0ee";
const EMPTY_PEAKS = new Float32Array(0);
const DEFAULT_VIEWPORT: TimelineViewport = { zoom: 1, startRatio: 0 };
const NORMALIZED_PEAKS_CACHE = new WeakMap<number[], Float32Array>();

interface TrackTone {
  wave: string;
  lane: string;
  border: string;
}

const TRACK_TONES: TrackTone[] = [
  {
    wave: "#c7d4df",
    lane: "rgba(199, 212, 223, 0.07)",
    border: "rgba(199, 212, 223, 0.3)",
  },
  {
    wave: "#c4d9cf",
    lane: "rgba(196, 217, 207, 0.07)",
    border: "rgba(196, 217, 207, 0.3)",
  },
  {
    wave: "#ded0b8",
    lane: "rgba(222, 208, 184, 0.07)",
    border: "rgba(222, 208, 184, 0.3)",
  },
  {
    wave: "#d8c7da",
    lane: "rgba(216, 199, 218, 0.07)",
    border: "rgba(216, 199, 218, 0.3)",
  },
  {
    wave: "#e0c7c1",
    lane: "rgba(224, 199, 193, 0.07)",
    border: "rgba(224, 199, 193, 0.3)",
  },
  {
    wave: "#cdd6c6",
    lane: "rgba(205, 214, 198, 0.07)",
    border: "rgba(205, 214, 198, 0.3)",
  },
];

function meterDb(level: number): string {
  if (level <= 0.001) return "−∞";
  return Math.max(-48, 20 * Math.log10(level)).toFixed(0);
}

function formatZoomLabel(zoom: number): string {
  if (zoom < 1.05) return "1×";
  if (zoom >= 10) return `${Math.round(zoom)}×`;
  return `${Number(zoom.toFixed(1))}×`;
}

function normalizeWheelDelta(delta: number, deltaMode: number): number {
  if (deltaMode === 1) return delta * 16;
  if (deltaMode === 2) return delta * 400;
  return delta;
}

const WaveformCanvas = memo(function WaveformCanvas({
  peaks,
  tone,
  width,
  startRatio,
  zoom,
}: {
  peaks: Float32Array;
  tone: TrackTone;
  width: number;
  startRatio: number;
  zoom: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const drawWidth = Math.max(1, Math.floor(width));
    const drawHeight = WAVEFORM_HEIGHT;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const backingWidth = Math.max(1, Math.round(drawWidth * dpr));
    const backingHeight = Math.max(1, Math.round(drawHeight * dpr));

    if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
      canvas.width = backingWidth;
      canvas.height = backingHeight;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, drawWidth, drawHeight);

    const midY = drawHeight * 0.5;
    if (peaks.length < 2) {
      ctx.fillStyle = tone.border;
      ctx.fillRect(0, midY - 0.5, drawWidth, 1);
      return;
    }

    const count = peaks.length;
    const maxIndex = count - 1;
    const spanRatio = 1 / Math.max(1, zoom);
    const startFloat = startRatio * maxIndex;
    const visibleSpan = spanRatio * maxIndex;
    const endFloat = Math.min(maxIndex, startFloat + visibleSpan);
    const halfMax = drawHeight * 0.46;

    ctx.fillStyle = tone.wave;
    ctx.beginPath();

    if (visibleSpan >= drawWidth) {
      // Bucketed max-peak downsampling: constant O(viewportWidth) draw cost.
      const step = visibleSpan / drawWidth;
      for (let x = 0; x < drawWidth; x += 1) {
        const bStart = Math.max(0, Math.floor(startFloat + x * step));
        const bEnd = Math.min(
          count,
          Math.max(bStart + 1, Math.ceil(startFloat + (x + 1) * step)),
        );
        let maxAmp = 0;
        for (let i = bStart; i < bEnd; i += 1) {
          const v = peaks[i];
          if (v > maxAmp) maxAmp = v;
        }
        const half = Math.max(0.7, maxAmp * halfMax);
        ctx.rect(x, midY - half, 1, half * 2);
      }
      ctx.fill();
      return;
    }

    // Zoomed-in smooth mirrored envelope polygon with one neighbor outside each edge.
    const iStart = Math.max(0, Math.floor(startFloat) - 1);
    const iEnd = Math.min(maxIndex, Math.ceil(endFloat) + 1);
    const denom = Math.max(1e-6, visibleSpan);

    for (let i = iStart; i <= iEnd; i += 1) {
      const x = ((i - startFloat) / denom) * drawWidth;
      const half = Math.max(0.7, peaks[i] * halfMax);
      if (i === iStart) {
        ctx.moveTo(x, midY - half);
      } else {
        ctx.lineTo(x, midY - half);
      }
    }
    for (let i = iEnd; i >= iStart; i -= 1) {
      const x = ((i - startFloat) / denom) * drawWidth;
      const half = Math.max(0.7, peaks[i] * halfMax);
      ctx.lineTo(x, midY + half);
    }
    ctx.closePath();
    ctx.fill();
  }, [peaks, tone, width, startRatio, zoom]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 block h-full w-full"
    />
  );
});

const TimeRuler = memo(function TimeRuler({
  duration,
  usableWidth,
  viewport,
  scrubbing,
  onPointerDown,
  onPointerMove,
  onPointerUp,
}: {
  duration: number;
  usableWidth: number;
  viewport: TimelineViewport;
  scrubbing: boolean;
  onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => void;
  onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => void;
}) {
  const ticks = useMemo(
    () => computeRulerTicks(duration, usableWidth, viewport),
    [duration, usableWidth, viewport],
  );

  return (
    <div
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onLostPointerCapture={onPointerUp}
      className={`relative h-6 shrink-0 touch-none select-none overflow-hidden border-b border-outline-variant font-mono text-[10px] text-on-surface-variant ${
        scrubbing ? "cursor-grabbing" : "cursor-pointer"
      }`}
    >
      <div
        className="relative h-full"
        style={{ marginLeft: TRACK_OFFSET }}
      >
        {ticks.map((tick) => {
          const percent = tick.ratio * 100;
          const isNearStart = tick.ratio < 0.03;
          const isNearEnd = tick.ratio > 0.97;
          return (
            <div
              key={`${tick.major ? "M" : "m"}-${tick.time.toFixed(3)}`}
              className="pointer-events-none absolute inset-y-0"
              style={{ left: `${percent}%` }}
            >
              {tick.major ? (
                <span
                  className={`block whitespace-nowrap leading-none ${
                    isNearStart
                      ? "translate-x-0"
                      : isNearEnd
                        ? "-translate-x-full"
                        : "-translate-x-1/2"
                  }`}
                >
                  {tick.label}
                </span>
              ) : null}
              <span
                className={`absolute bottom-0 left-0 w-px ${
                  tick.major
                    ? "h-2 bg-outline"
                    : "h-1 bg-outline-variant"
                }`}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
});

interface MarqueeRect {
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
}

function defaultMergedLabel(selected: EditorTrack[]): string {
  const shortNames = selected.map((track) =>
    track.label
      .replace(/\s*\([^)]*\)\s*/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
  const joined = shortNames.slice(0, 2).join(" + ");
  const suffix = shortNames.length > 2 ? ` +${shortNames.length - 2}` : "";
  return `Merged: ${joined}${suffix}`.slice(0, 120);
}

const TrackRow = memo(function TrackRow({
  track,
  groupChanged,
  peaks,
  peaksError,
  tone,
  isMuted,
  isSelected,
  isMultiSelected,
  trackStudio,
  isPendingDelete,
  deleting,
  waveWidth,
  startRatio,
  zoom,
  onToggleMute,
  onTrackLabelClick,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}: {
  track: EditorTrack;
  groupChanged: boolean;
  peaks: Float32Array;
  peaksError: boolean;
  tone: TrackTone;
  isMuted: boolean;
  isSelected: boolean;
  isMultiSelected: boolean;
  trackStudio?: RealtimeStudioParams;
  isPendingDelete: boolean;
  deleting: boolean;
  waveWidth: number;
  startRatio: number;
  zoom: number;
  onToggleMute: (id: string) => void;
  onTrackLabelClick: (
    id: string,
    modifiers: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  ) => void;
  onRequestDelete: (id: string) => void;
  onCancelDelete: () => void;
  onConfirmDelete: (id: string) => void;
}) {
  const highlighted = isSelected || isMultiSelected;
  return (
    <div>
      {groupChanged ? (
        <div className="mb-1 mt-3 flex items-center gap-2 first:mt-0">
          <span
            className="size-1.5 rounded-full"
            style={{ backgroundColor: tone.wave }}
          />
          <p className="text-[10px] font-medium uppercase tracking-[0.08em] text-on-surface-variant">
            {track.group}
          </p>
        </div>
      ) : null}
      <div className="flex items-center gap-2 py-1" data-track-row={track.id}>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onToggleMute(track.id);
          }}
          aria-label={`${isMuted ? "Unmute" : "Mute"} ${track.label}`}
          className="grid size-7 shrink-0 place-items-center rounded-full text-on-surface-variant transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
        >
          <Icon name={isMuted ? "volume_off" : "volume_up"} size={15} />
        </button>
        <div
          className={`relative h-10 min-w-0 flex-1 overflow-hidden rounded border transition-[border-color] duration-150 ease-standard ${
            isMuted && !highlighted ? "opacity-60" : ""
          }`}
          style={{
            borderColor: highlighted ? "transparent" : tone.border,
            backgroundColor: tone.lane,
          }}
        >
          <WaveformCanvas
            peaks={peaks}
            tone={tone}
            width={waveWidth}
            startRatio={startRatio}
            zoom={zoom}
          />
          {highlighted ? (
            <>
              <span
                className="pointer-events-none absolute inset-0"
                style={{
                  backgroundColor: SELECTION_COLOR,
                  opacity: 0.08,
                }}
              />
              <span
                className="pointer-events-none absolute inset-0 rounded border-2"
                style={{ borderColor: SELECTION_COLOR }}
              />
            </>
          ) : null}
          {peaks.length < 2 ? (
            <div className="pointer-events-none absolute inset-0 grid place-items-center text-[11px] text-on-surface-variant">
              {peaksError ? (
                <span>Waveform unavailable</span>
              ) : (
                <span className="flex items-center gap-2">
                  <span className="spinner" aria-hidden="true" />
                  Rendering waveform…
                </span>
              )}
            </div>
          ) : null}
          <div className="pointer-events-none absolute inset-0 flex items-center justify-between gap-2 px-2">
            <button
              type="button"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                onTrackLabelClick(track.id, {
                  ctrlKey: event.ctrlKey,
                  metaKey: event.metaKey,
                  shiftKey: event.shiftKey,
                });
              }}
              aria-pressed={highlighted}
              aria-label={`Use ${track.label} as the effect input`}
              title="Click to select · Ctrl/Shift+click or drag rectangle to multi-select"
              className={`pointer-events-auto max-w-[78%] rounded px-1.5 py-0.5 text-left text-[11px] font-medium transition-colors duration-150 ease-standard ${
                highlighted
                  ? ""
                  : `bg-surface-container/90 hover:bg-surface-container-highest ${
                      isMuted ? "text-on-surface-variant" : "text-on-surface"
                    }`
              }`}
              style={
                highlighted
                  ? {
                      backgroundColor: SELECTION_COLOR,
                      color: "#0b0b0b",
                    }
                  : undefined
              }
            >
              <span className="flex min-w-0 items-center gap-1.5">
                {highlighted ? (
                  <span
                    className="size-1.5 shrink-0 rounded-full bg-current"
                    aria-hidden="true"
                  />
                ) : null}
                <span className="truncate">{track.label}</span>
                {trackStudio?.enabled ? (
                  <span
                    className={`shrink-0 rounded px-1 py-0.5 font-mono text-[9px] leading-none ${
                      highlighted
                        ? "bg-black/15 text-[#0b0b0b]"
                        : "border border-outline-variant bg-surface-container-high text-on-surface"
                    }`}
                  >
                    {Math.abs(trackStudio.gain_db) >= 0.05
                      ? `FX ${trackStudio.gain_db > 0 ? "+" : ""}${trackStudio.gain_db.toFixed(1)} dB`
                      : "FX"}
                  </span>
                ) : null}
              </span>
            </button>
            {track.artifact ? (
              <span className="pointer-events-auto flex shrink-0 items-center gap-0.5 rounded-md border border-outline-variant/80 bg-surface-container/95 px-1 py-0.5 backdrop-blur-[2px]">
                {isPendingDelete ? (
                  <>
                    <span className="px-1 text-[10px] font-medium text-error">
                      Delete?
                    </span>
                    <button
                      type="button"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation();
                        onConfirmDelete(track.id);
                      }}
                      aria-label={`Confirm deleting ${track.label}`}
                      className="grid size-5 place-items-center rounded text-error transition-colors duration-150 ease-standard hover:bg-error-container"
                    >
                      <Icon name="check" size={14} />
                    </button>
                    <button
                      type="button"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation();
                        onCancelDelete();
                      }}
                      aria-label="Cancel delete"
                      className="grid size-5 place-items-center rounded text-on-surface/80 transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </>
                ) : (
                  <>
                    <a
                      href={track.artifact.download_url}
                      download
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => event.stopPropagation()}
                      aria-label={`Download ${track.label}`}
                      title="Download track"
                      className="grid size-5 place-items-center rounded text-on-surface/85 transition-colors duration-150 ease-standard hover:bg-surface-container-highest hover:text-on-surface"
                    >
                      <Icon name="download" size={14} />
                    </a>
                    <button
                      type="button"
                      disabled={deleting}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation();
                        onRequestDelete(track.id);
                      }}
                      aria-label={`Delete ${track.label}`}
                      title="Delete track"
                      className="grid size-5 place-items-center rounded text-on-surface/85 transition-colors duration-150 ease-standard hover:bg-error-container hover:text-error disabled:opacity-60"
                    >
                      <span className="grid size-3.5 place-items-center">
                        {deleting ? (
                          <span className="spinner" aria-hidden="true" />
                        ) : (
                          <Icon name="delete" size={14} />
                        )}
                      </span>
                    </button>
                  </>
                )}
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
});

const HorizontalScrollbar = memo(function HorizontalScrollbar({
  viewport,
  playheadRatio,
  onChangeStartRatio,
}: {
  viewport: TimelineViewport;
  playheadRatio: number;
  onChangeStartRatio: (startRatio: number) => void;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const dragOffsetRef = useRef(0);

  const thumbFraction = 1 / Math.max(1, viewport.zoom);
  const maxStart = Math.max(0, 1 - thumbFraction);
  const scrollPercent = maxStart > 0 ? (viewport.startRatio / maxStart) * 100 : 0;

  function ratioFromClientX(clientX: number): number | null {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return null;
    return (clientX - rect.left) / rect.width;
  }

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const pointerRatio = ratioFromClientX(event.clientX);
    if (pointerRatio === null) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    draggingRef.current = true;

    const insideThumb =
      pointerRatio >= viewport.startRatio &&
      pointerRatio <= viewport.startRatio + thumbFraction;
    if (insideThumb) {
      dragOffsetRef.current = pointerRatio - viewport.startRatio;
    } else {
      dragOffsetRef.current = thumbFraction * 0.5;
      onChangeStartRatio(
        Math.min(maxStart, Math.max(0, pointerRatio - dragOffsetRef.current)),
      );
    }
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (!draggingRef.current) return;
    const pointerRatio = ratioFromClientX(event.clientX);
    if (pointerRatio === null) return;
    onChangeStartRatio(
      Math.min(maxStart, Math.max(0, pointerRatio - dragOffsetRef.current)),
    );
  }

  function handlePointerUp(event: React.PointerEvent<HTMLDivElement>) {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    }
  }

  return (
    <div
      className="mt-2 shrink-0"
      style={{ paddingLeft: TRACK_OFFSET }}
    >
      <div
        ref={trackRef}
        role="scrollbar"
        aria-orientation="horizontal"
        aria-label="Timeline horizontal scroll"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(scrollPercent)}
        tabIndex={0}
        onKeyDown={(event) => {
          const step = thumbFraction * 0.2;
          if (event.key === "ArrowLeft") {
            event.preventDefault();
            onChangeStartRatio(Math.max(0, viewport.startRatio - step));
          } else if (event.key === "ArrowRight") {
            event.preventDefault();
            onChangeStartRatio(Math.min(maxStart, viewport.startRatio + step));
          }
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onLostPointerCapture={handlePointerUp}
        className="relative h-3 cursor-pointer touch-none select-none overflow-hidden rounded-full border border-outline-variant bg-surface-container-lowest"
      >
        <div
          className="absolute inset-y-0 rounded-full bg-outline/50 transition-colors duration-150 ease-standard hover:bg-outline"
          style={{
            left: `${viewport.startRatio * 100}%`,
            width: `${thumbFraction * 100}%`,
          }}
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 w-px bg-primary"
          style={{
            left: `${Math.min(100, Math.max(0, playheadRatio * 100))}%`,
          }}
        />
      </div>
    </div>
  );
});

const OutputMeter = memo(function OutputMeter({
  left = 0,
  right = 0,
  subscribeLevels,
}: {
  left?: number;
  right?: number;
  subscribeLevels?: (
    listener: (levels: { left: number; right: number }) => void,
  ) => () => void;
}) {
  const leftBarRef = useRef<HTMLDivElement | null>(null);
  const rightBarRef = useRef<HTMLDivElement | null>(null);
  const dbRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const paint = (nextLeft: number, nextRight: number) => {
      if (leftBarRef.current) {
        leftBarRef.current.style.transform = `scaleY(${Math.max(0.03, Math.min(1, nextLeft))})`;
      }
      if (rightBarRef.current) {
        rightBarRef.current.style.transform = `scaleY(${Math.max(0.03, Math.min(1, nextRight))})`;
      }
      if (dbRef.current) {
        dbRef.current.textContent = `${meterDb(Math.max(nextLeft, nextRight))} dB`;
      }
    };
    paint(left, right);
    if (!subscribeLevels) return;
    return subscribeLevels((next) => paint(next.left, next.right));
  }, [left, right, subscribeLevels]);

  return (
    <div className="flex w-14 shrink-0 flex-col items-center gap-2 border-l border-outline-variant pl-3">
      <span className="text-[10px] uppercase tracking-[0.08em] text-on-surface-variant">
        Out
      </span>
      <div className="flex min-h-0 flex-1 items-end justify-center gap-1.5 py-1">
        <div className="flex h-full w-3 items-end overflow-hidden rounded-sm bg-surface-container-highest">
          <div
            ref={leftBarRef}
            className="h-full w-full origin-bottom rounded-sm bg-primary will-change-transform"
            style={{
              transform: `scaleY(${Math.max(0.03, Math.min(1, left))})`,
            }}
          />
        </div>
        <div className="flex h-full w-3 items-end overflow-hidden rounded-sm bg-surface-container-highest">
          <div
            ref={rightBarRef}
            className="h-full w-full origin-bottom rounded-sm bg-primary will-change-transform"
            style={{
              transform: `scaleY(${Math.max(0.03, Math.min(1, right))})`,
            }}
          />
        </div>
      </div>
      <span className="font-mono text-[10px] text-on-surface-variant">
        L R
      </span>
      <span ref={dbRef} className="font-mono text-[10px] text-on-surface">
        {meterDb(Math.max(left, right))} dB
      </span>
    </div>
  );
});

function Timeline({
  tracks,
  muted,
  onToggleMute,
  autoSolo,
  onToggleAutoSolo,
  selectedTrackId,
  onSelectTrack,
  onDeleteTrack,
  deletingTrackId = null,
  duration,
  currentTime,
  getCurrentTime,
  onSeek,
  isPlaying,
  onTogglePlay,
  levels,
  subscribeLevels,
  processing,
  studioParamsByTrack,
  onMergeTracks,
  onAuditionMergeTracks,
  merging = false,
  mergeError = null,
}: TimelineProps) {
  const interactionRef = useRef<HTMLDivElement | null>(null);
  const laneRef = useRef<HTMLDivElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const scrubbingRef = useRef(false);
  const panningRef = useRef(false);
  const marqueeActiveRef = useRef(false);
  const laneDownPosRef = useRef<{
    clientX: number;
    clientY: number;
    localX: number;
    localY: number;
  } | null>(null);
  const panStartXRef = useRef(0);
  const panStartRatioRef = useRef(0);
  const pendingSeekRef = useRef<number | null>(null);
  const seekRafRef = useRef<number | null>(null);
  const playRafRef = useRef<number | null>(null);

  const [scrubbing, setScrubbing] = useState(false);
  const [panning, setPanning] = useState(false);
  const [marquee, setMarquee] = useState<MarqueeRect | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [rawMultiIds, setRawMultiIds] = useState<string[]>([]);
  const [mergeLabelDraft, setMergeLabelDraft] = useState("");
  const [containerWidth, setContainerWidth] = useState(800);
  const [rawViewport, setViewport] = useState<TimelineViewport>(DEFAULT_VIEWPORT);

  const trackIdSet = useMemo(
    () => new Set(tracks.map((track) => track.id)),
    [tracks],
  );
  const multiSelectedIds = useMemo(
    () => rawMultiIds.filter((trackId) => trackIdSet.has(trackId)),
    [rawMultiIds, trackIdSet],
  );
  const multiSelectedSet = useMemo(
    () => new Set(multiSelectedIds),
    [multiSelectedIds],
  );
  const selectedMergeTracks = useMemo(
    () => tracks.filter((track) => multiSelectedSet.has(track.id)),
    [tracks, multiSelectedSet],
  );
  const suggestedMergeLabel = useMemo(
    () =>
      selectedMergeTracks.length >= 2
        ? defaultMergedLabel(selectedMergeTracks)
        : "Merged Audio",
    [selectedMergeTracks],
  );

  const clearMultiSelect = useCallback(() => {
    setRawMultiIds([]);
    setMergeLabelDraft("");
  }, []);

  useEffect(() => {
    if (multiSelectedIds.length === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        clearMultiSelect();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [clearMultiSelect, multiSelectedIds.length]);

  const handleTrackLabelClick = useCallback(
    (
      trackId: string,
      modifiers: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
    ) => {
      if (modifiers.ctrlKey || modifiers.metaKey) {
        const base =
          multiSelectedIds.length > 0 ? multiSelectedIds : [selectedTrackId];
        const next = base.includes(trackId)
          ? base.filter((item) => item !== trackId)
          : [...base, trackId];
        if (next.length <= 1) {
          setRawMultiIds([]);
          if (next[0]) onSelectTrack(next[0]);
        } else {
          setRawMultiIds(next);
        }
        return;
      }

      if (modifiers.shiftKey) {
        const anchorId = multiSelectedIds[0] ?? selectedTrackId;
        const anchorIndex = tracks.findIndex((t) => t.id === anchorId);
        const clickedIndex = tracks.findIndex((t) => t.id === trackId);
        if (anchorIndex !== -1 && clickedIndex !== -1) {
          const [lo, hi] =
            anchorIndex <= clickedIndex
              ? [anchorIndex, clickedIndex]
              : [clickedIndex, anchorIndex];
          const rangeIds = tracks.slice(lo, hi + 1).map((t) => t.id);
          if (rangeIds.length >= 2) {
            setRawMultiIds(rangeIds);
            return;
          }
        }
      }

      setRawMultiIds([]);
      setMergeLabelDraft("");
      onSelectTrack(trackId);
    },
    [multiSelectedIds, onSelectTrack, selectedTrackId, tracks],
  );

  const hitTestMarquee = useCallback((rect: MarqueeRect): string[] => {
    const lane = laneRef.current;
    if (!lane) return [];
    const laneBounds = lane.getBoundingClientRect();
    const selTop = Math.min(rect.startY, rect.currentY);
    const selBottom = Math.max(rect.startY, rect.currentY);
    const selLeft = Math.min(rect.startX, rect.currentX);
    const selRight = Math.max(rect.startX, rect.currentX);

    const rows = lane.querySelectorAll<HTMLElement>("[data-track-row]");
    const hits: string[] = [];
    rows.forEach((row) => {
      const id = row.dataset.trackRow;
      if (!id) return;
      const box = row.getBoundingClientRect();
      const rowTop = box.top - laneBounds.top + lane.scrollTop;
      const rowBottom = box.bottom - laneBounds.top + lane.scrollTop;
      const rowLeft = box.left - laneBounds.left + TRACK_OFFSET;
      const rowRight = box.right - laneBounds.left;
      const overlapsY = rowBottom >= selTop && rowTop <= selBottom;
      const overlapsX = rowRight >= selLeft && rowLeft <= selRight;
      if (overlapsY && overlapsX) {
        hits.push(id);
      }
    });
    return hits;
  }, []);

  const handleConfirmMerge = useCallback(async () => {
    if (!onMergeTracks || multiSelectedIds.length < 2 || merging) return;
    const label = mergeLabelDraft.trim() || suggestedMergeLabel;
    try {
      await onMergeTracks(multiSelectedIds, label);
      clearMultiSelect();
    } catch {
      // Error is rendered by parent via mergeError.
    }
  }, [
    clearMultiSelect,
    mergeLabelDraft,
    merging,
    multiSelectedIds,
    onMergeTracks,
    suggestedMergeLabel,
  ]);

  const maxZoom = useMemo(() => computeMaxZoom(duration), [duration]);
  const viewport = useMemo(
    () => clampViewport(rawViewport, maxZoom),
    [rawViewport, maxZoom],
  );
  const viewportRef = useRef(viewport);
  const maxZoomRef = useRef(maxZoom);
  const usableWidthRef = useRef(Math.max(1, containerWidth - TRACK_OFFSET));

  const usableWidth = Math.max(1, containerWidth - TRACK_OFFSET);

  useEffect(() => {
    viewportRef.current = viewport;
  }, [viewport]);

  useEffect(() => {
    maxZoomRef.current = maxZoom;
  }, [maxZoom]);

  useEffect(() => {
    usableWidthRef.current = usableWidth;
  }, [usableWidth]);

  // Measure the lane width once and update reactively on resize.
  useEffect(() => {
    const el = laneRef.current;
    if (!el) return;
    const measure = () => {
      const next = el.clientWidth;
      if (next > 0) {
        setContainerWidth((prev) => (prev === next ? prev : next));
        usableWidthRef.current = Math.max(1, next - TRACK_OFFSET);
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const peaksQueries = useQueries({
    queries: tracks.map((track) => ({
      queryKey: ["peaks", track.peaksSrc],
      queryFn: async () => {
        const response = await fetch(track.peaksSrc, {
          credentials: "include",
        });
        if (!response.ok) throw new Error("Waveform unavailable");
        return (await response.json()) as PeaksResponse;
      },
      staleTime: Infinity,
    })),
  });

  // Cache normalized Float32Arrays in a WeakMap keyed by raw peaks array identity.
  const normalizedPeaks = useMemo(() => {
    return tracks.map((_track, index) => {
      const raw = peaksQueries[index]?.data?.peaks;
      if (!raw || raw.length === 0) return EMPTY_PEAKS;
      const hit = NORMALIZED_PEAKS_CACHE.get(raw);
      if (hit) return hit;
      const norm = normalizePeaks(raw);
      NORMALIZED_PEAKS_CACHE.set(raw, norm);
      return norm;
    });
  }, [tracks, peaksQueries]);

  const paintPlayhead = useCallback(
    (overrideTime?: number) => {
      const element = playheadRef.current;
      if (!element) return;
      const time = overrideTime ?? getCurrentTime();
      const width = usableWidthRef.current;
      const x = timeToViewportX(time, duration, width, viewportRef.current);
      if (x < -6 || x > width + 6) {
        element.style.opacity = "0";
        return;
      }
      element.style.opacity = "1";
      element.style.transform = `translate3d(${TRACK_OFFSET + x}px, 0, 0)`;
    },
    [duration, getCurrentTime],
  );

  useEffect(() => {
    paintPlayhead();
    if (!isPlaying) return;
    const loop = () => {
      const time = getCurrentTime();
      const current = viewportRef.current;
      if (current.zoom > 1 && !scrubbingRef.current && duration > 0) {
        const ratio = Math.min(1, Math.max(0, time / duration));
        const span = 1 / current.zoom;
        if (ratio > current.startRatio + span * 0.96 || ratio < current.startRatio) {
          const next = clampViewport(
            { zoom: current.zoom, startRatio: ratio - 0.15 / current.zoom },
            maxZoomRef.current,
          );
          if (next.startRatio !== current.startRatio) {
            viewportRef.current = next;
            setViewport(next);
          }
        }
      }
      paintPlayhead(time);
      playRafRef.current = requestAnimationFrame(loop);
    };
    playRafRef.current = requestAnimationFrame(loop);
    return () => {
      if (playRafRef.current !== null) {
        cancelAnimationFrame(playRafRef.current);
        playRafRef.current = null;
      }
    };
  }, [isPlaying, paintPlayhead, getCurrentTime, duration]);

  useEffect(() => {
    paintPlayhead();
  }, [currentTime, viewport, usableWidth, paintPlayhead]);

  // Cancel any queued scrub RAF on unmount.
  useEffect(() => {
    return () => {
      if (seekRafRef.current !== null) {
        cancelAnimationFrame(seekRafRef.current);
      }
    };
  }, []);

  // Native non-passive wheel listener so Alt/Ctrl/Meta+Wheel zooms without zooming the browser.
  useEffect(() => {
    const el = interactionRef.current;
    if (!el) return;

    const handleWheel = (event: WheelEvent) => {
      const usable = Math.max(1, usableWidthRef.current);

      if (event.altKey || event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const rect = el.getBoundingClientRect();
        const anchorFraction = Math.min(
          1,
          Math.max(0, (event.clientX - rect.left - TRACK_OFFSET) / usable),
        );
        const deltaY = normalizeWheelDelta(event.deltaY, event.deltaMode);
        if (deltaY === 0) return;
        const factor = Math.exp(-deltaY * 0.0025);
        setViewport((prev) =>
          zoomAtAnchor(prev, prev.zoom * factor, anchorFraction, maxZoomRef.current),
        );
        return;
      }

      if (viewportRef.current.zoom <= 1) return;

      const isHorizontalSwipe =
        Math.abs(event.deltaX) > Math.abs(event.deltaY) &&
        Math.abs(event.deltaX) > 0;
      if (event.shiftKey || isHorizontalSwipe) {
        event.preventDefault();
        const rawDelta = event.shiftKey
          ? event.deltaY || event.deltaX
          : event.deltaX;
        const deltaPx = normalizeWheelDelta(rawDelta, event.deltaMode);
        if (deltaPx === 0) return;
        setViewport((prev) => panByViewportFraction(prev, deltaPx / usable));
      }
    };

    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => el.removeEventListener("wheel", handleWheel);
  }, []);

  const toolbarZoomAnchor = useCallback(
    (current: TimelineViewport): number => {
      if (duration <= 0) return 0.5;
      const playheadRatio = Math.min(1, Math.max(0, getCurrentTime() / duration));
      const span = 1 / current.zoom;
      if (
        playheadRatio >= current.startRatio &&
        playheadRatio <= current.startRatio + span
      ) {
        return (playheadRatio - current.startRatio) * current.zoom;
      }
      return 0.5;
    },
    [duration, getCurrentTime],
  );

  const handleZoomIn = useCallback(() => {
    setViewport((prev) =>
      zoomAtAnchor(prev, prev.zoom * 1.5, toolbarZoomAnchor(prev), maxZoomRef.current),
    );
  }, [toolbarZoomAnchor]);

  const handleZoomOut = useCallback(() => {
    setViewport((prev) => {
      const next = prev.zoom / 1.5;
      return zoomAtAnchor(
        prev,
        next < 1.05 ? 1 : next,
        toolbarZoomAnchor(prev),
        maxZoomRef.current,
      );
    });
  }, [toolbarZoomAnchor]);

  const handleResetZoom = useCallback(() => {
    setViewport(DEFAULT_VIEWPORT);
  }, []);

  const handleScrollbarChange = useCallback((startRatio: number) => {
    setViewport((prev) =>
      clampViewport({ zoom: prev.zoom, startRatio }, maxZoomRef.current),
    );
  }, []);

  const handleRequestDelete = useCallback((id: string) => {
    setPendingDelete(id);
  }, []);

  const handleCancelDelete = useCallback(() => {
    setPendingDelete(null);
  }, []);

  const handleConfirmDelete = useCallback(
    (id: string) => {
      setPendingDelete(null);
      onDeleteTrack(id);
    },
    [onDeleteTrack],
  );

  const timeAt = useCallback(
    (clientX: number): number | null => {
      const rect = laneRef.current?.getBoundingClientRect();
      if (!rect) return null;
      return clientXToTime(
        clientX,
        rect.left,
        TRACK_OFFSET,
        Math.max(1, rect.width - TRACK_OFFSET),
        duration,
        viewportRef.current,
      );
    },
    [duration],
  );

  const flushSeek = useCallback(
    (target: number) => {
      paintPlayhead(target);
      pendingSeekRef.current = target;
      if (seekRafRef.current !== null) return;
      seekRafRef.current = requestAnimationFrame(() => {
        seekRafRef.current = null;
        const queued = pendingSeekRef.current;
        pendingSeekRef.current = null;
        if (queued !== null) onSeek(queued);
      });
    },
    [onSeek, paintPlayhead],
  );

  const startScrub = useCallback(
    (event: React.PointerEvent<HTMLElement>, ignoreInteractive: boolean) => {
      // Middle-mouse drag pans horizontally when zoomed.
      if (event.button === 1 && viewportRef.current.zoom > 1) {
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        panningRef.current = true;
        panStartXRef.current = event.clientX;
        panStartRatioRef.current = viewportRef.current.startRatio;
        setPanning(true);
        return;
      }

      if (event.button !== 0) return;
      if (ignoreInteractive) {
        const target = event.target as HTMLElement;
        if (target.closest("button,a,input,select")) return;
      }
      const time = timeAt(event.clientX);
      if (time === null) return;

      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      scrubbingRef.current = true;
      setScrubbing(true);
      paintPlayhead(time);
      onSeek(time);
    },
    [onSeek, paintPlayhead, timeAt],
  );

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button === 1 && viewportRef.current.zoom > 1) {
        startScrub(event, true);
        return;
      }
      if (event.button !== 0) return;
      const target = event.target as HTMLElement;
      if (target.closest("button,a,input,select")) return;

      if (event.ctrlKey || event.metaKey || event.shiftKey) {
        const row = target.closest<HTMLElement>("[data-track-row]");
        const rowId = row?.dataset.trackRow;
        if (rowId) {
          event.preventDefault();
          event.stopPropagation();
          handleTrackLabelClick(rowId, {
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
            shiftKey: event.shiftKey,
          });
          return;
        }
      }

      const lane = laneRef.current;
      if (lane) {
        const laneRect = lane.getBoundingClientRect();
        laneDownPosRef.current = {
          clientX: event.clientX,
          clientY: event.clientY,
          localX: event.clientX - laneRect.left,
          localY: event.clientY - laneRect.top + lane.scrollTop,
        };
      }
      marqueeActiveRef.current = false;
      startScrub(event, true);
    },
    [handleTrackLabelClick, startScrub],
  );

  const handleHandlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      laneDownPosRef.current = null;
      marqueeActiveRef.current = false;
      startScrub(event, false);
    },
    [startScrub],
  );

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (panningRef.current) {
        const deltaPx = panStartXRef.current - event.clientX;
        const deltaFraction = deltaPx / Math.max(1, usableWidthRef.current);
        setViewport((prev) =>
          clampViewport(
            {
              zoom: prev.zoom,
              startRatio: panStartRatioRef.current + deltaFraction / prev.zoom,
            },
            maxZoomRef.current,
          ),
        );
        return;
      }

      const downPos = laneDownPosRef.current;
      if (downPos && tracks.length >= 2) {
        const dy = Math.abs(event.clientY - downPos.clientY);
        if (!marqueeActiveRef.current && dy >= 8) {
          marqueeActiveRef.current = true;
          scrubbingRef.current = false;
          setScrubbing(false);
          if (seekRafRef.current !== null) {
            cancelAnimationFrame(seekRafRef.current);
            seekRafRef.current = null;
          }
          pendingSeekRef.current = null;
        }
        if (marqueeActiveRef.current) {
          const lane = laneRef.current;
          if (lane) {
            const laneRect = lane.getBoundingClientRect();
            const nextRect: MarqueeRect = {
              startX: downPos.localX,
              startY: downPos.localY,
              currentX: event.clientX - laneRect.left,
              currentY: event.clientY - laneRect.top + lane.scrollTop,
            };
            setMarquee(nextRect);
            setRawMultiIds(hitTestMarquee(nextRect));
          }
          return;
        }
      }

      if (!scrubbingRef.current) return;
      const target = timeAt(event.clientX);
      if (target !== null) flushSeek(target);
    },
    [flushSeek, hitTestMarquee, timeAt, tracks.length],
  );

  const endScrub = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (panningRef.current) {
        panningRef.current = false;
        setPanning(false);
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
          event.currentTarget.releasePointerCapture?.(event.pointerId);
        }
        return;
      }
      if (marqueeActiveRef.current) {
        marqueeActiveRef.current = false;
        const downPos = laneDownPosRef.current;
        laneDownPosRef.current = null;
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
          event.currentTarget.releasePointerCapture?.(event.pointerId);
        }
        const lane = laneRef.current;
        if (downPos && lane) {
          const laneRect = lane.getBoundingClientRect();
          const finalRect: MarqueeRect = {
            startX: downPos.localX,
            startY: downPos.localY,
            currentX: event.clientX - laneRect.left,
            currentY: event.clientY - laneRect.top + lane.scrollTop,
          };
          const hits = hitTestMarquee(finalRect);
          if (hits.length === 1) {
            setRawMultiIds([]);
            onSelectTrack(hits[0]);
          } else {
            setRawMultiIds(hits);
          }
        }
        setMarquee(null);
        return;
      }
      laneDownPosRef.current = null;
      if (!scrubbingRef.current) return;
      scrubbingRef.current = false;
      setScrubbing(false);
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      }
      if (seekRafRef.current !== null) {
        cancelAnimationFrame(seekRafRef.current);
        seekRafRef.current = null;
      }
      pendingSeekRef.current = null;
      const target = timeAt(event.clientX);
      if (target !== null) {
        paintPlayhead(target);
        onSeek(target);
      }
    },
    [hitTestMarquee, onSeek, onSelectTrack, paintPlayhead, timeAt],
  );

  const playheadRatio =
    duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0;

  return (
    <section className="rounded-xl border border-outline-variant bg-surface-container p-5 lg:flex lg:h-full lg:min-h-0 lg:flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onTogglePlay}
            aria-label={isPlaying ? "Pause" : "Play"}
            title="Play / Pause (Space)"
            className="grid size-10 place-items-center rounded-full bg-primary text-on-primary transition-[opacity,transform] duration-100 ease-standard hover:opacity-90 active:scale-95"
          >
            <Icon name={isPlaying ? "pause" : "play_arrow"} size={20} />
          </button>
          <span className="font-mono text-[12px] text-on-surface">
            {formatMediaTime(currentTime)} / {formatMediaTime(duration)}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-[12px] text-on-surface-variant">
            Space play · Drag box or Ctrl+click to multi-select · Alt/Ctrl+scroll zoom.
          </p>
          <div
            role="group"
            aria-label="Timeline zoom"
            className="inline-flex h-7 items-center rounded-full border border-outline-variant bg-surface-container-low p-0.5"
          >
            <button
              type="button"
              onClick={handleZoomOut}
              disabled={viewport.zoom <= 1}
              aria-label="Zoom out"
              title="Zoom out (Alt/Ctrl + scroll down)"
              className="grid size-6 place-items-center rounded-full text-on-surface-variant transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span aria-hidden="true" className="text-[15px] leading-none">
                −
              </span>
            </button>
            <button
              type="button"
              onClick={handleResetZoom}
              aria-label="Reset zoom"
              title="Fit entire timeline (1×)"
              className="h-6 min-w-[2.5rem] rounded-full px-1.5 font-mono text-[11px] font-medium text-on-surface transition-colors duration-150 ease-standard hover:bg-surface-container-high"
            >
              {formatZoomLabel(viewport.zoom)}
            </button>
            <button
              type="button"
              onClick={handleZoomIn}
              disabled={viewport.zoom >= maxZoom}
              aria-label="Zoom in"
              title="Zoom in (Alt/Ctrl + scroll up)"
              className="grid size-6 place-items-center rounded-full text-on-surface-variant transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Icon name="add" size={14} />
            </button>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoSolo}
            onClick={onToggleAutoSolo}
            title="Automatically mute other tracks when selecting a track"
            className={`inline-flex h-7 items-center gap-2 rounded-full border px-2.5 text-[11px] font-medium transition-colors duration-150 ease-standard ${
              autoSolo
                ? "border-primary bg-primary text-on-primary"
                : "border-outline-variant bg-surface-container-low text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface"
            }`}
          >
            <span
              aria-hidden="true"
              className={`size-1.5 rounded-full ${
                autoSolo ? "bg-on-primary" : "bg-on-surface-variant/60"
              }`}
            />
            Auto-solo
          </button>
        </div>
      </div>

      {onMergeTracks && multiSelectedIds.length >= 2 ? (
        <div
          role="region"
          aria-label="Merge stems"
          className="mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-outline-variant bg-surface-container-low px-3 py-2"
        >
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <span className="text-[12px] font-medium text-on-surface">
              {multiSelectedIds.length} stems selected
            </span>
            <input
              type="text"
              value={mergeLabelDraft}
              onChange={(event) => setMergeLabelDraft(event.target.value)}
              placeholder={suggestedMergeLabel}
              aria-label="Merged track name"
              disabled={merging}
              className="h-7 min-w-[12rem] flex-1 rounded-md border border-outline-variant bg-surface-container px-2.5 text-[12px] text-on-surface placeholder:text-on-surface-variant/70 focus:border-on-surface focus:outline-none disabled:opacity-50"
            />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {onAuditionMergeTracks ? (
              <button
                type="button"
                disabled={merging}
                onClick={() => onAuditionMergeTracks(multiSelectedIds)}
                title="Unmute only the selected stems to audition their blend"
                className="inline-flex h-7 items-center rounded-full border border-outline-variant px-2.5 text-[11px] font-medium text-on-surface transition-colors duration-150 ease-standard hover:bg-surface-container-high disabled:opacity-50"
              >
                Audition mix
              </button>
            ) : null}
            <button
              type="button"
              disabled={merging}
              onClick={clearMultiSelect}
              className="inline-flex h-7 items-center rounded-full border border-outline-variant px-2.5 text-[11px] font-medium text-on-surface-variant transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface disabled:opacity-50"
            >
              Clear
            </button>
            <button
              type="button"
              disabled={merging}
              onClick={() => void handleConfirmMerge()}
              className="inline-flex h-7 items-center gap-1.5 rounded-full bg-primary px-3 text-[11px] font-medium text-on-primary transition-colors duration-150 ease-standard hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {merging ? <span className="spinner" aria-hidden="true" /> : null}
              {merging ? "Merging…" : "Merge stems"}
            </button>
          </div>
          {mergeError ? (
            <p role="alert" className="w-full text-[11px] text-error">
              {mergeError}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="mt-4 flex min-h-0 gap-3 lg:flex-1">
        <div
          ref={interactionRef}
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <TimeRuler
            duration={duration}
            usableWidth={usableWidth}
            viewport={viewport}
            scrubbing={scrubbing || panning}
            onPointerDown={handleHandlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={endScrub}
          />

          <div className="relative mt-2 h-[20rem] min-h-0 lg:h-auto lg:flex-1">
            <div
              ref={laneRef}
              className={`absolute inset-0 touch-none select-none overflow-y-auto overflow-x-hidden overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${
                marquee
                  ? "cursor-crosshair"
                  : scrubbing || panning
                    ? "cursor-grabbing"
                    : "cursor-default"
              }`}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={endScrub}
              onPointerCancel={endScrub}
              onLostPointerCapture={endScrub}
            >
              {marquee ? (
                <div
                  data-testid="marquee-box"
                  aria-hidden="true"
                  className="pointer-events-none absolute z-30 rounded-sm border"
                  style={{
                    left: Math.min(marquee.startX, marquee.currentX),
                    top: Math.min(marquee.startY, marquee.currentY),
                    width: Math.abs(marquee.currentX - marquee.startX),
                    height: Math.abs(marquee.currentY - marquee.startY),
                    borderColor: SELECTION_COLOR,
                    backgroundColor: "rgba(142, 192, 238, 0.14)",
                  }}
                />
              ) : null}
              {tracks.map((track, index) => (
                <TrackRow
                  key={track.id}
                  track={track}
                  groupChanged={
                    index === 0 || tracks[index - 1].group !== track.group
                  }
                  peaks={normalizedPeaks[index] ?? EMPTY_PEAKS}
                  peaksError={Boolean(peaksQueries[index]?.isError)}
                  tone={TRACK_TONES[index % TRACK_TONES.length]}
                  isMuted={Boolean(muted[track.id])}
                  isSelected={
                    multiSelectedIds.length === 0 &&
                    selectedTrackId === track.id
                  }
                  isMultiSelected={multiSelectedSet.has(track.id)}
                  trackStudio={studioParamsByTrack?.[track.id]}
                  isPendingDelete={pendingDelete === track.id}
                  deleting={deletingTrackId === track.id}
                  waveWidth={usableWidth}
                  startRatio={viewport.startRatio}
                  zoom={viewport.zoom}
                  onToggleMute={onToggleMute}
                  onTrackLabelClick={handleTrackLabelClick}
                  onRequestDelete={handleRequestDelete}
                  onCancelDelete={handleCancelDelete}
                  onConfirmDelete={handleConfirmDelete}
                />
              ))}

              {processing.map((run) => (
                <div key={run.id} className="flex items-center gap-2 py-1">
                  <span className="grid size-7 shrink-0 place-items-center">
                    <span className="spinner" aria-hidden="true" />
                  </span>
                  <div className="relative flex h-10 flex-1 items-center justify-between overflow-hidden rounded border border-dashed border-outline-variant bg-surface-container-low px-2 text-[12px] text-on-surface-variant">
                    {typeof run.percent === "number" && run.percent > 0 ? (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-y-0 left-0 bg-primary/10 transition-[width] duration-300"
                        style={{
                          width: `${Math.max(0, Math.min(100, run.percent))}%`,
                        }}
                      />
                    ) : null}
                    <span className="relative">Processing {run.label}</span>
                    {typeof run.percent === "number" ? (
                      <span className="relative font-mono text-[11px] text-on-surface-variant">
                        {run.percent}%
                      </span>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>

            <div
              ref={playheadRef}
              className="pointer-events-none absolute -top-2 bottom-0 left-0 -ml-[5px] w-[11px] will-change-transform"
              style={{ transform: `translate3d(${TRACK_OFFSET}px, 0, 0)` }}
            >
              <div
                role="slider"
                tabIndex={0}
                aria-label="Playhead"
                aria-valuemin={0}
                aria-valuemax={Math.round(duration)}
                aria-valuenow={Math.round(currentTime)}
                aria-valuetext={formatMediaTime(currentTime)}
                onKeyDown={(event) => {
                  const step = event.shiftKey ? 15 : 5;
                  if (event.key === "ArrowLeft") {
                    event.preventDefault();
                    onSeek(Math.max(0, getCurrentTime() - step));
                  } else if (event.key === "ArrowRight") {
                    event.preventDefault();
                    onSeek(Math.min(duration, getCurrentTime() + step));
                  } else if (event.key === "Home") {
                    event.preventDefault();
                    onSeek(0);
                  } else if (event.key === "End") {
                    event.preventDefault();
                    onSeek(duration);
                  }
                }}
                onPointerDown={handleHandlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={endScrub}
                onPointerCancel={endScrub}
                onLostPointerCapture={endScrub}
                className={`pointer-events-auto -mx-1 -mt-1 flex touch-none justify-center px-1 pb-1 pt-1 ${
                  scrubbing ? "cursor-grabbing" : "cursor-grab"
                }`}
              >
                <svg
                  width="11"
                  height="8"
                  viewBox="0 0 11 8"
                  aria-hidden="true"
                  className="block shrink-0 text-primary"
                >
                  <polygon points="0,0 11,0 5.5,8" fill="currentColor" />
                </svg>
              </div>
              <span className="absolute bottom-0 left-[5px] top-[7px] w-px bg-primary" />
            </div>
          </div>

          {viewport.zoom > 1 ? (
            <HorizontalScrollbar
              viewport={viewport}
              playheadRatio={playheadRatio}
              onChangeStartRatio={handleScrollbarChange}
            />
          ) : null}
        </div>

        <OutputMeter
          left={levels?.left ?? 0}
          right={levels?.right ?? 0}
          subscribeLevels={subscribeLevels}
        />
      </div>
    </section>
  );
}

export default memo(Timeline);
