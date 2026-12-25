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
  levels: { left: number; right: number };
  processing: ProcessingRun[];
  studioParamsByTrack?: Record<string, RealtimeStudioParams>;
  trackVolumesDb?: Record<string, number>;
  onChangeTrackVolume?: (id: string, volumeDb: number) => void;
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

function formatVolumeDb(db: number): string {
  const normalized = Math.abs(db) < 0.05 ? 0 : db;
  const formatted =
    Math.abs(normalized - Math.round(normalized)) < 0.05
      ? `${Math.round(normalized)}`
      : normalized.toFixed(1);
  return `${normalized > 0 ? "+" : ""}${formatted} dB`;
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
  mergeMode,
  isMergeChecked,
  trackStudio,
  volumeDb,
  isPendingDelete,
  deleting,
  waveWidth,
  startRatio,
  zoom,
  onToggleMute,
  onSelectTrack,
  onToggleMergeTrack,
  onChangeVolume,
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
  mergeMode: boolean;
  isMergeChecked: boolean;
  trackStudio?: RealtimeStudioParams;
  volumeDb: number;
  isPendingDelete: boolean;
  deleting: boolean;
  waveWidth: number;
  startRatio: number;
  zoom: number;
  onToggleMute: (id: string) => void;
  onSelectTrack: (id: string) => void;
  onToggleMergeTrack: (id: string) => void;
  onChangeVolume?: (id: string, volumeDb: number) => void;
  onRequestDelete: (id: string) => void;
  onCancelDelete: () => void;
  onConfirmDelete: (id: string) => void;
}) {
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
      <div className="flex items-center gap-2 py-1">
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
            isMuted && !isSelected ? "opacity-60" : ""
          }`}
          style={{
            borderColor: isSelected ? "transparent" : tone.border,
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
          {isSelected ? (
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
            <div className="pointer-events-auto flex min-w-0 max-w-[58%] items-center gap-1.5">
              {mergeMode ? (
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={isMergeChecked}
                  aria-label={`Select ${track.label} to merge`}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleMergeTrack(track.id);
                  }}
                  className={`grid size-4 shrink-0 place-items-center rounded border transition-colors duration-150 ease-standard ${
                    isMergeChecked
                      ? "border-primary bg-primary text-on-primary"
                      : "border-outline bg-surface-container/95 text-transparent hover:border-on-surface"
                  }`}
                >
                  <Icon name="check" size={12} />
                </button>
              ) : null}
              <button
                type="button"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  if (event.ctrlKey || event.metaKey) {
                    onToggleMergeTrack(track.id);
                    return;
                  }
                  onSelectTrack(track.id);
                }}
                aria-pressed={isSelected}
                aria-label={`Use ${track.label} as the effect input`}
                title="Click to select · Ctrl/Cmd+click to select for merge"
                className={`min-w-0 rounded px-1.5 py-0.5 text-left text-[11px] font-medium transition-colors duration-150 ease-standard ${
                  isSelected
                    ? ""
                    : `bg-surface-container/90 hover:bg-surface-container-highest ${
                        isMuted ? "text-on-surface-variant" : "text-on-surface"
                      }`
                }`}
                style={
                  isSelected
                    ? {
                        backgroundColor: SELECTION_COLOR,
                        color: "#0b0b0b",
                      }
                    : undefined
                }
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {isSelected ? (
                    <span
                      className="size-1.5 shrink-0 rounded-full bg-current"
                      aria-hidden="true"
                    />
                  ) : null}
                  <span className="truncate">{track.label}</span>
                  {trackStudio?.enabled ? (
                    <span
                      className={`shrink-0 rounded px-1 py-0.5 font-mono text-[9px] leading-none ${
                        isSelected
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
            </div>
            <span className="pointer-events-auto flex shrink-0 items-center gap-1 rounded-md border border-outline-variant/80 bg-surface-container/95 px-1.5 py-0.5 backdrop-blur-[2px]">
              {onChangeVolume ? (
                <span
                  className="hidden items-center gap-1.5 sm:inline-flex"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => event.stopPropagation()}
                >
                  <input
                    type="range"
                    min={-24}
                    max={12}
                    step={0.5}
                    value={volumeDb}
                    aria-label={`Volume for ${track.label}`}
                    title={`Track volume (${formatVolumeDb(volumeDb)})`}
                    onChange={(event) =>
                      onChangeVolume(track.id, Number(event.target.value))
                    }
                    className="h-1 w-14 cursor-pointer accent-primary"
                  />
                  <button
                    type="button"
                    onClick={() => onChangeVolume(track.id, 0)}
                    title="Click to reset volume to 0 dB"
                    aria-label={`Reset volume for ${track.label}`}
                    className={`w-11 text-right font-mono text-[10px] leading-none transition-colors duration-150 ease-standard ${
                      Math.abs(volumeDb) >= 0.05
                        ? "text-on-surface"
                        : "text-on-surface-variant hover:text-on-surface"
                    }`}
                  >
                    {formatVolumeDb(volumeDb)}
                  </button>
                </span>
              ) : null}
              {track.artifact ? (
                <>
                  {onChangeVolume ? (
                    <span
                      aria-hidden="true"
                      className="hidden h-3 w-px bg-outline-variant sm:inline-block"
                    />
                  ) : null}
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
                </>
              ) : null}
            </span>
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
  left,
  right,
}: {
  left: number;
  right: number;
}) {
  return (
    <div className="flex w-14 shrink-0 flex-col items-center gap-2 border-l border-outline-variant pl-3">
      <span className="text-[10px] uppercase tracking-[0.08em] text-on-surface-variant">
        Out
      </span>
      <div className="flex min-h-0 flex-1 items-end justify-center gap-1.5 py-1">
        {[left, right].map((level, index) => (
          <div
            key={index}
            className="flex h-full w-3 items-end overflow-hidden rounded-sm bg-surface-container-highest"
          >
            <div
              className="h-full w-full origin-bottom rounded-sm bg-primary will-change-transform"
              style={{
                transform: `scaleY(${Math.max(0.03, Math.min(1, level))})`,
              }}
            />
          </div>
        ))}
      </div>
      <span className="font-mono text-[10px] text-on-surface-variant">
        L R
      </span>
      <span className="font-mono text-[10px] text-on-surface">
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
  processing,
  studioParamsByTrack,
  trackVolumesDb,
  onChangeTrackVolume,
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
  const panStartXRef = useRef(0);
  const panStartRatioRef = useRef(0);
  const pendingSeekRef = useRef<number | null>(null);
  const seekRafRef = useRef<number | null>(null);
  const playRafRef = useRef<number | null>(null);

  const [scrubbing, setScrubbing] = useState(false);
  const [panning, setPanning] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [mergeMode, setMergeMode] = useState(false);
  const [rawMergeIds, setRawMergeIds] = useState<string[]>([]);
  const [mergeLabelDraft, setMergeLabelDraft] = useState("");
  const [containerWidth, setContainerWidth] = useState(800);
  const [rawViewport, setViewport] = useState<TimelineViewport>(DEFAULT_VIEWPORT);

  const trackIdSet = useMemo(
    () => new Set(tracks.map((track) => track.id)),
    [tracks],
  );
  const mergeIds = useMemo(
    () => rawMergeIds.filter((trackId) => trackIdSet.has(trackId)),
    [rawMergeIds, trackIdSet],
  );
  const unmutedTrackIds = useMemo(
    () => tracks.filter((track) => !muted[track.id]).map((track) => track.id),
    [tracks, muted],
  );
  const selectedMergeTracks = useMemo(
    () => tracks.filter((track) => mergeIds.includes(track.id)),
    [tracks, mergeIds],
  );
  const suggestedMergeLabel = useMemo(
    () =>
      selectedMergeTracks.length >= 2
        ? defaultMergedLabel(selectedMergeTracks)
        : "Merged Audio",
    [selectedMergeTracks],
  );

  const openMergeMode = useCallback(() => {
    const seed =
      unmutedTrackIds.length >= 2
        ? unmutedTrackIds
        : unmutedTrackIds.length === 1
          ? unmutedTrackIds
          : [selectedTrackId];
    setMergeMode(true);
    setRawMergeIds(seed);
    setMergeLabelDraft("");
    if (seed.length >= 2) {
      onAuditionMergeTracks?.(seed);
    }
  }, [onAuditionMergeTracks, selectedTrackId, unmutedTrackIds]);

  const closeMergeMode = useCallback(() => {
    setMergeMode(false);
    setRawMergeIds([]);
    setMergeLabelDraft("");
  }, []);

  const handleToggleMergeTrack = useCallback(
    (trackId: string) => {
      if (!mergeMode) {
        const seed = Array.from(new Set([selectedTrackId, trackId]));
        setMergeMode(true);
        setRawMergeIds(seed);
        setMergeLabelDraft("");
        if (seed.length >= 2) {
          onAuditionMergeTracks?.(seed);
        }
        return;
      }
      const next = mergeIds.includes(trackId)
        ? mergeIds.filter((item) => item !== trackId)
        : [...mergeIds, trackId];
      setRawMergeIds(next);
      if (next.length >= 2) {
        onAuditionMergeTracks?.(next);
      }
    },
    [mergeIds, mergeMode, onAuditionMergeTracks, selectedTrackId],
  );

  const handleConfirmMerge = useCallback(async () => {
    if (!onMergeTracks || mergeIds.length < 2 || merging) return;
    const label = mergeLabelDraft.trim() || suggestedMergeLabel;
    try {
      await onMergeTracks(mergeIds, label);
      closeMergeMode();
    } catch {
      // Error is rendered by parent via mergeError.
    }
  }, [
    closeMergeMode,
    mergeIds,
    mergeLabelDraft,
    merging,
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
      startScrub(event, true);
    },
    [startScrub],
  );

  const handleHandlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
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
      if (!scrubbingRef.current) return;
      const target = timeAt(event.clientX);
      if (target !== null) flushSeek(target);
    },
    [flushSeek, timeAt],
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
    [onSeek, paintPlayhead, timeAt],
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
            Space to play · Alt/Ctrl+scroll to zoom · Shift+scroll to pan.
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
          {onMergeTracks && tracks.length >= 2 ? (
            <button
              type="button"
              aria-pressed={mergeMode}
              onClick={mergeMode ? closeMergeMode : openMergeMode}
              title="Select 2 or more stems, dial their volumes, and merge them into a nested track"
              className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium transition-colors duration-150 ease-standard ${
                mergeMode
                  ? "border-primary bg-primary text-on-primary"
                  : unmutedTrackIds.length >= 2
                    ? "border-on-surface bg-surface-container-high text-on-surface hover:bg-surface-container-highest"
                    : "border-outline-variant bg-surface-container-low text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface"
              }`}
            >
              {mergeMode
                ? "Merging…"
                : unmutedTrackIds.length >= 2
                  ? `Merge open (${unmutedTrackIds.length})`
                  : "Merge stems"}
            </button>
          ) : null}
        </div>
      </div>

      {mergeMode ? (
        <div
          role="region"
          aria-label="Merge stems"
          className="mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-outline-variant bg-surface-container-low px-3 py-2"
        >
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <span className="text-[12px] font-medium text-on-surface">
              {mergeIds.length >= 2
                ? `Merge ${mergeIds.length} stems`
                : "Select at least 2 stems to merge"}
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
            <button
              type="button"
              disabled={merging}
              onClick={closeMergeMode}
              className="inline-flex h-7 items-center rounded-full border border-outline-variant px-2.5 text-[11px] font-medium text-on-surface-variant transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={mergeIds.length < 2 || merging}
              onClick={() => void handleConfirmMerge()}
              className="inline-flex h-7 items-center gap-1.5 rounded-full bg-primary px-3 text-[11px] font-medium text-on-primary transition-colors duration-150 ease-standard hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {merging ? <span className="spinner" aria-hidden="true" /> : null}
              {merging ? "Merging…" : "Merge & add track"}
            </button>
          </div>
          {mergeError ? (
            <p
              role="alert"
              className="w-full text-[11px] text-error"
            >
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
                scrubbing || panning ? "cursor-grabbing" : "cursor-default"
              }`}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={endScrub}
              onPointerCancel={endScrub}
              onLostPointerCapture={endScrub}
            >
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
                  isSelected={selectedTrackId === track.id}
                  mergeMode={mergeMode}
                  isMergeChecked={mergeIds.includes(track.id)}
                  trackStudio={studioParamsByTrack?.[track.id]}
                  volumeDb={trackVolumesDb?.[track.id] ?? 0}
                  isPendingDelete={pendingDelete === track.id}
                  deleting={deletingTrackId === track.id}
                  waveWidth={usableWidth}
                  startRatio={viewport.startRatio}
                  zoom={viewport.zoom}
                  onToggleMute={onToggleMute}
                  onSelectTrack={onSelectTrack}
                  onToggleMergeTrack={handleToggleMergeTrack}
                  onChangeVolume={onChangeTrackVolume}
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

        <OutputMeter left={levels.left} right={levels.right} />
      </div>
    </section>
  );
}

export default memo(Timeline);
