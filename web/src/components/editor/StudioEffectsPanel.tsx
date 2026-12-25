import { memo, useEffect, useId, useRef, useState } from "react";
import {
  DEFAULT_STUDIO_PARAMS,
  STUDIO_PRESETS,
  type StudioPreset,
} from "../../lib/effects";
import {
  renderMixWav,
  renderStudioWav,
  type MixTrackInput,
  type RealtimeStudioParams,
} from "../../lib/studioDsp";
import Icon from "../Icon";

export interface ActiveMixTrack extends MixTrackInput {
  id: string;
  label: string;
}

interface StudioEffectsPanelProps {
  params: RealtimeStudioParams;
  onChange: (next: RealtimeStudioParams) => void;
  trackSrc: string | null;
  trackLabel: string;
  mixTracks?: ActiveMixTrack[];
  embedded?: boolean;
}

const PARAM_KEYS: (keyof RealtimeStudioParams)[] = [
  "enabled",
  "gain_db",
  "highpass_hz",
  "body_db",
  "mud_db",
  "presence_db",
  "deesser",
  "compressor_threshold_db",
  "compressor_ratio",
  "compressor_attack_ms",
  "compressor_release_ms",
  "limiter_db",
];

function formatDb(value: number): string {
  const normalized = Math.abs(value) < 0.05 ? 0 : value;
  return `${normalized > 0 ? "+" : ""}${normalized.toFixed(1)} dB`;
}

function matchesPreset(
  preset: StudioPreset,
  params: RealtimeStudioParams,
): boolean {
  return PARAM_KEYS.every((key) => params[key] === preset.params[key]);
}

function toDownloadName(trackLabel: string): string {
  const cleaned = trackLabel
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${cleaned || "track"}-studio.wav`;
}

function StudioSlider({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (value: number) => void;
}) {
  const id = useId();
  return (
    <div>
      <div className="flex items-center justify-between gap-3 text-[11px] text-on-surface-variant">
        <label htmlFor={id}>{label}</label>
        <span className="font-mono text-on-surface">{display}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="mt-1.5 h-1.5 w-full cursor-pointer"
      />
    </div>
  );
}

function StudioGroup({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <p className="text-[12px] font-medium text-on-surface">{title}</p>
      <div className="mt-2.5 space-y-3">{children}</div>
    </div>
  );
}

function StudioEffectsPanel({
  params,
  onChange,
  trackSrc,
  trackLabel,
  mixTracks,
  embedded = false,
}: StudioEffectsPanelProps) {
  const [open, setOpen] = useState(false);
  const [exporting, setExporting] = useState<"track" | "mix" | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const activeMixCount = mixTracks?.length ?? 0;
  const canExportMix = activeMixCount >= 2;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  function update<K extends keyof RealtimeStudioParams>(
    key: K,
    value: RealtimeStudioParams[K],
  ) {
    if (key === "enabled") {
      onChange({ ...params, enabled: value as boolean });
    } else {
      onChange({ ...params, enabled: true, [key]: value });
    }
  }

  function triggerDownload(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function handleExport() {
    if (!trackSrc || exporting) return;
    setExporting("track");
    setExportError(null);
    try {
      const blob = await renderStudioWav(trackSrc, params);
      triggerDownload(blob, toDownloadName(trackLabel));
    } catch (error) {
      if (mountedRef.current) {
        setExportError(
          error instanceof Error
            ? error.message
            : "Could not export studio WAV.",
        );
      }
    } finally {
      if (mountedRef.current) {
        setExporting(null);
      }
    }
  }

  async function handleExportMix() {
    if (!mixTracks || mixTracks.length < 2 || exporting) return;
    setExporting("mix");
    setExportError(null);
    try {
      const blob = await renderMixWav(mixTracks);
      triggerDownload(blob, "parecut-mix.wav");
    } catch (error) {
      if (mountedRef.current) {
        setExportError(
          error instanceof Error
            ? error.message
            : "Could not export mixed WAV.",
        );
      }
    } finally {
      if (mountedRef.current) {
        setExporting(null);
      }
    }
  }

  const Heading = embedded ? "h3" : "h2";

  return (
    <section
      aria-label="Studio effects"
      className={
        embedded
          ? "min-w-0 border-t border-outline-variant py-4"
          : "min-w-0 rounded-xl border border-outline-variant bg-surface-container p-5"
      }
    >
      <div className="flex items-start justify-between gap-3">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className="flex min-w-0 flex-1 items-start justify-between gap-2 text-left"
        >
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-2">
              <Heading
                className={
                  embedded
                    ? "text-[14px] font-medium text-on-surface"
                    : "text-[15px] font-medium text-on-surface"
                }
              >
                Studio effects
              </Heading>
              <span className="inline-flex h-5 shrink-0 items-center rounded-lg border border-outline-variant bg-surface-container-low px-2 text-[11px] font-medium text-on-surface-variant">
                Real-time
              </span>
            </span>
            <span className="mt-1 block truncate text-[12px] leading-5 text-on-surface-variant">
              {params.enabled
                ? `Active on ${trackLabel} · live playback, zero credits.`
                : `Off on ${trackLabel}. Expand or toggle on to shape this track.`}
            </span>
          </span>
          <Icon
            name={open ? "keyboard_arrow_up" : "keyboard_arrow_down"}
            size={18}
            className="mt-0.5 shrink-0 text-on-surface-variant"
          />
        </button>

        <button
          type="button"
          role="switch"
          aria-checked={params.enabled}
          aria-label="Enable studio effects"
          onClick={() => update("enabled", !params.enabled)}
          className={`inline-flex h-7 shrink-0 items-center rounded-[20px] border px-3 text-[11px] font-medium transition-colors duration-150 ease-standard ${
            params.enabled
              ? "border-primary bg-primary text-on-primary"
              : "border-outline bg-surface-container-low text-on-surface-variant hover:border-on-surface hover:bg-surface-container-high hover:text-on-surface"
          }`}
        >
          {params.enabled ? "On" : "Off"}
        </button>
      </div>

      {open ? (
        <>
          <div
            role="group"
            aria-label="Studio preset"
            className="mt-4 flex flex-wrap gap-1.5"
          >
            {STUDIO_PRESETS.map((preset) => {
              const active = matchesPreset(preset, params);
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setExportError(null);
                    onChange({ ...preset.params });
                  }}
                  className={`inline-flex h-6 items-center rounded-full border px-2.5 text-[11px] font-medium transition-colors duration-150 ease-standard ${
                    active
                      ? "border-primary bg-primary text-on-primary"
                      : "border-outline-variant text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface"
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          <div
            className={`mt-5 space-y-5 border-t border-outline-variant pt-4 transition-opacity duration-150 ease-standard ${
              params.enabled ? "opacity-100" : "opacity-60"
            }`}
          >
            <StudioGroup title="Volume / Gain">
              <StudioSlider
                label="Gain"
                value={params.gain_db}
                min={-24}
                max={24}
                step={0.5}
                display={formatDb(params.gain_db)}
                onChange={(value) => update("gain_db", value)}
              />
            </StudioGroup>

            <StudioGroup title="Tone & EQ">
              <StudioSlider
                label="High-pass"
                value={params.highpass_hz}
                min={20}
                max={300}
                step={5}
                display={`${Math.round(params.highpass_hz)} Hz`}
                onChange={(value) => update("highpass_hz", value)}
              />
              <StudioSlider
                label="Body (120 Hz)"
                value={params.body_db}
                min={-12}
                max={12}
                step={0.5}
                display={formatDb(params.body_db)}
                onChange={(value) => update("body_db", value)}
              />
              <StudioSlider
                label="Mud (320 Hz)"
                value={params.mud_db}
                min={-12}
                max={6}
                step={0.5}
                display={formatDb(params.mud_db)}
                onChange={(value) => update("mud_db", value)}
              />
              <StudioSlider
                label="Presence (3.5 kHz)"
                value={params.presence_db}
                min={-12}
                max={12}
                step={0.5}
                display={formatDb(params.presence_db)}
                onChange={(value) => update("presence_db", value)}
              />
              <StudioSlider
                label="De-esser"
                value={params.deesser}
                min={0}
                max={1}
                step={0.05}
                display={`${Math.round(params.deesser * 100)}%`}
                onChange={(value) => update("deesser", value)}
              />
            </StudioGroup>

            <StudioGroup title="Dynamics">
              <StudioSlider
                label="Compressor threshold"
                value={params.compressor_threshold_db}
                min={-60}
                max={0}
                step={1}
                display={`${Math.round(params.compressor_threshold_db)} dB`}
                onChange={(value) => update("compressor_threshold_db", value)}
              />
              <StudioSlider
                label="Compressor ratio"
                value={params.compressor_ratio}
                min={1}
                max={20}
                step={0.1}
                display={`${params.compressor_ratio.toFixed(1)}:1`}
                onChange={(value) => update("compressor_ratio", value)}
              />
              <StudioSlider
                label="Compressor attack"
                value={params.compressor_attack_ms}
                min={0.1}
                max={200}
                step={0.1}
                display={`${params.compressor_attack_ms.toFixed(1)} ms`}
                onChange={(value) => update("compressor_attack_ms", value)}
              />
              <StudioSlider
                label="Compressor release"
                value={params.compressor_release_ms}
                min={10}
                max={1000}
                step={10}
                display={`${Math.round(params.compressor_release_ms)} ms`}
                onChange={(value) => update("compressor_release_ms", value)}
              />
              <StudioSlider
                label="Limiter ceiling"
                value={params.limiter_db}
                min={-12}
                max={0}
                step={0.5}
                display={formatDb(params.limiter_db)}
                onChange={(value) => update("limiter_db", value)}
              />
            </StudioGroup>
          </div>

          {exportError ? (
            <p
              role="alert"
              className="mt-4 rounded-lg border border-error/25 bg-error-container px-3 py-2 text-[12px] leading-4 text-on-error-container"
            >
              {exportError}
            </p>
          ) : null}

          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-outline-variant pt-4">
            <button
              type="button"
              onClick={() => {
                setExportError(null);
                onChange({ ...DEFAULT_STUDIO_PARAMS });
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-[20px] border border-outline px-3 text-[12px] font-medium text-on-surface-variant transition-colors duration-150 ease-standard hover:border-on-surface hover:bg-surface-container-high hover:text-on-surface"
            >
              <Icon name="restart_alt" size={14} />
              Reset
            </button>

            <div className="flex flex-wrap items-center gap-2">
              {canExportMix ? (
                <button
                  type="button"
                  disabled={exporting !== null}
                  onClick={() => void handleExportMix()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-[20px] border border-outline px-3 text-[12px] font-medium text-on-surface transition-colors duration-150 ease-standard hover:border-on-surface hover:bg-surface-container-high disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {exporting === "mix" ? (
                    <span
                      className="size-3 animate-spin rounded-full border-[1.5px] border-on-surface/30 border-t-on-surface"
                      aria-hidden="true"
                    />
                  ) : (
                    <Icon name="download" size={14} />
                  )}
                  {exporting === "mix"
                    ? "Exporting mix…"
                    : `Export mix (${activeMixCount})`}
                </button>
              ) : null}

              <button
                type="button"
                disabled={!trackSrc || exporting !== null}
                onClick={() => void handleExport()}
                className="inline-flex h-8 items-center gap-1.5 rounded-[20px] bg-primary px-3 text-[12px] font-medium text-on-primary transition-colors duration-150 ease-standard hover:bg-on-surface disabled:cursor-not-allowed disabled:opacity-50"
              >
                {exporting === "track" ? (
                  <span
                    className="size-3 animate-spin rounded-full border-[1.5px] border-on-primary/30 border-t-on-primary"
                    aria-hidden="true"
                  />
                ) : (
                  <Icon name="download" size={14} />
                )}
                {exporting === "track" ? "Exporting…" : "Export WAV"}
              </button>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}

export default memo(StudioEffectsPanel);
