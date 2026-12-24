import { memo, useState } from "react";
import { Link } from "react-router-dom";
import type {
  ArabicDialect,
  AudioFormat,
  EffectName,
  Job,
  StudioChain,
  TranscriptionLanguage,
} from "../../api/types";
import { estimateEffectCredits } from "../../lib/credits";
import {
  ARABIC_DIALECTS,
  AUDIO_FORMATS,
  DEFAULT_ARABIC_DIALECT,
  DEFAULT_AUDIO_FORMAT,
  DEFAULT_LANGUAGES,
  EFFECTS,
  ENHANCE_PRESETS,
  latestRun,
  RUNNING_STATUSES,
  TRANSCRIPTION_LANGUAGES,
  type EffectDefinition,
  type EnhancePreset,
} from "../../lib/effects";
import type { RealtimeStudioParams } from "../../lib/studioDsp";
import CreditAmount from "../CreditAmount";
import Icon from "../Icon";
import SpeakerRoles from "../SpeakerRoles";
import StudioEffectsPanel, {
  type ActiveMixTrack,
} from "./StudioEffectsPanel";

interface Shortfall {
  required: number;
  available: number;
}

interface InspectorProps {
  effects: Job[];
  durationSeconds?: number | null;
  applying: EffectName | null;
  onApply: (
    effect: EffectName,
    enhanceMix?: number,
    studio?: StudioChain,
    languages?: TranscriptionLanguage[],
    audioFormat?: AudioFormat,
    arabicDialect?: ArabicDialect,
    dereverb?: boolean,
  ) => void;
  inputLabel: string;
  selectedTrackSrc: string | null;
  selectedTrackLabel: string;
  studioParams: RealtimeStudioParams;
  onStudioChange: (next: RealtimeStudioParams) => void;
  activeMixTracks?: ActiveMixTrack[];
  error: string | null;
  shortfall: Shortfall | null;
  transcriptJob: Job | null;
  speakerJob: Job | null;
  onSpeakerUpdated: () => void;
  defaultMix: number;
  defaultDereverb?: boolean;
  defaultLanguages: TranscriptionLanguage[];
  defaultAudioFormat: AudioFormat;
  defaultDialect: ArabicDialect;
}

const STATUS_STYLES: Record<string, string> = {
  queued: "border border-outline-variant text-on-surface-variant",
  running: "bg-surface-container-high text-on-surface",
  completed: "bg-primary text-on-primary",
  failed: "bg-error-container text-on-error-container",
};

const STATUS_LABELS: Record<string, string> = {
  queued: "Queued",
  running: "Processing",
  completed: "Applied",
  failed: "Failed",
};

function RunState({ run }: { run: Job | null }) {
  if (!run) return null;
  return (
    <span
      className={`inline-flex h-6 shrink-0 items-center gap-2 rounded-lg px-2 text-[11px] font-medium ${STATUS_STYLES[run.status] ?? STATUS_STYLES.queued}`}
    >
      {RUNNING_STATUSES.has(run.status) ? (
        <span className="spinner" aria-hidden="true" />
      ) : null}
      {STATUS_LABELS[run.status] ?? run.status}
    </span>
  );
}

function LanguagePicker({
  languages,
  onToggle,
  dialect,
  onDialect,
}: {
  languages: TranscriptionLanguage[];
  onToggle: (language: TranscriptionLanguage) => void;
  dialect: ArabicDialect;
  onDialect: (dialect: ArabicDialect) => void;
}) {
  const arabic = languages.includes("ar");
  return (
    <div className="mt-4">
      <p className="text-[12px] font-medium text-on-surface">
        Languages in the soundtrack
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {TRANSCRIPTION_LANGUAGES.map(({ code, label }) => {
          const active = languages.includes(code);
          return (
            <button
              key={code}
              type="button"
              aria-pressed={active}
              onClick={() => onToggle(code)}
              className={`inline-flex h-7 items-center rounded-full border px-3 text-[11px] font-medium transition-colors duration-150 ease-standard focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-on-surface ${
                active
                  ? "border-primary bg-primary text-on-primary"
                  : "border-outline text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface"
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {arabic ? (
        <div className="mt-3">
          <p className="text-[12px] font-medium text-on-surface">
            Arabic dialect
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {ARABIC_DIALECTS.map(({ code, label }) => {
              const active = dialect === code;
              return (
                <button
                  key={code}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onDialect(code)}
                  className={`inline-flex h-6 items-center rounded-full border px-2.5 text-[10px] font-medium transition-colors duration-150 ease-standard focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-on-surface ${
                    active
                      ? "border-primary bg-primary text-on-primary"
                      : "border-outline-variant text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-[11px] leading-4 text-on-surface-variant">
            Arabic uses a dialect-tuned Whisper model. Pick the closest dialect
            so the vocabulary and spelling match the speaker.
          </p>
        </div>
      ) : null}

      <p className="mt-2 text-[11px] leading-4 text-on-surface-variant">
        Select every language present. Multiple languages run the model once per
        language and merge the results, so processing takes longer.
      </p>
    </div>
  );
}

function matchesPreset(
  preset: EnhancePreset,
  mix: number,
  dereverb: boolean,
): boolean {
  return mix === preset.mix && dereverb === preset.dereverb;
}

function EffectRow({
  definition,
  durationSeconds,
  run,
  busy,
  disabled,
  mix,
  onMix,
  dereverb,
  onDereverb,
  onPreset,
  languages,
  onLanguages,
  dialect,
  onDialect,
  onApply,
}: {
  definition: EffectDefinition;
  durationSeconds?: number | null;
  run: Job | null;
  busy: boolean;
  disabled: boolean;
  mix: number;
  onMix: (value: number) => void;
  dereverb: boolean;
  onDereverb: (value: boolean) => void;
  onPreset: (preset: EnhancePreset) => void;
  languages: TranscriptionLanguage[];
  onLanguages: (language: TranscriptionLanguage) => void;
  dialect: ArabicDialect;
  onDialect: (dialect: ArabicDialect) => void;
  onApply: (
    enhanceMix?: number,
    studio?: StudioChain,
    languages?: TranscriptionLanguage[],
    arabicDialect?: ArabicDialect,
    dereverb?: boolean,
  ) => void;
}) {
  const running = run !== null && RUNNING_STATUSES.has(run.status);
  const isEnhance = definition.name === "enhance";
  const isTranscribe = definition.name === "transcribe";
  const credits = estimateEffectCredits(durationSeconds, definition.name, {
    dereverb,
    languages,
  });

  return (
    <article className="border-t border-outline-variant py-5 first:border-t-0 first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-[14px] font-medium text-on-surface">
            {definition.label}
          </h3>
          <p className="mt-1 text-[12px] leading-5 text-on-surface-variant">
            {definition.description}
          </p>
        </div>
        <RunState run={run} />
      </div>

      {isEnhance ? (
        <div className="mt-4">
          <div
            role="group"
            aria-label="Enhancement preset"
            className="mb-3 flex flex-wrap gap-1.5"
          >
            {ENHANCE_PRESETS.map((preset) => {
              const active = matchesPreset(preset, mix, dereverb);
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  disabled={busy || running}
                  onClick={() => onPreset(preset)}
                  className={`inline-flex h-6 items-center rounded-full border px-2.5 text-[11px] font-medium transition-colors duration-150 ease-standard disabled:cursor-not-allowed disabled:opacity-50 ${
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
          <div className="flex items-center justify-between text-[12px] text-on-surface-variant">
            <label htmlFor="enhance-mix">Mix</label>
            <span className="font-mono text-on-surface">{mix}%</span>
          </div>
          <input
            id="enhance-mix"
            type="range"
            min={0}
            max={100}
            step={5}
            value={mix}
            disabled={busy || running}
            onChange={(event) => onMix(Number(event.target.value))}
            className="mt-2 h-1.5 w-full cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-50"
          />
          <label className="mt-3 flex items-center justify-between gap-3 text-[12px] text-on-surface">
            <span>Remove room echo (De-Reverb)</span>
            <input
              type="checkbox"
              checked={dereverb}
              disabled={busy || running}
              onChange={(event) => onDereverb(event.target.checked)}
              className="size-4 accent-primary disabled:cursor-not-allowed disabled:opacity-50"
            />
          </label>
        </div>
      ) : null}

      {isTranscribe ? (
        <LanguagePicker
          languages={languages}
          onToggle={onLanguages}
          dialect={dialect}
          onDialect={onDialect}
        />
      ) : null}

      <button
        type="button"
        disabled={disabled}
        onClick={() =>
          onApply(
            isEnhance ? mix / 100 : undefined,
            undefined,
            isTranscribe ? languages : undefined,
            isTranscribe && languages.includes("ar") ? dialect : undefined,
            isEnhance ? dereverb : undefined,
          )
        }
        className="mt-4 inline-flex h-8 items-center gap-2 rounded-[16px] border border-outline px-3 text-[12px] font-medium text-on-surface transition-colors duration-150 ease-standard hover:border-on-surface hover:bg-surface-container-high disabled:cursor-not-allowed disabled:opacity-50"
      >
        {busy ? <span className="spinner" aria-hidden="true" /> : null}
        {busy ? (
          "Applying…"
        ) : (
          <>
            <span>
              {run?.status === "completed" ? "Apply again" : definition.action}
            </span>
            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-on-surface-variant">
              · <CreditAmount value={credits} size={13} />
            </span>
          </>
        )}
      </button>
    </article>
  );
}

function DownloadLink({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      download
      className="inline-flex h-8 items-center gap-1.5 rounded-[16px] border border-outline px-3 text-[12px] font-medium text-on-surface transition-colors duration-150 ease-standard hover:bg-surface-container-high"
    >
      <Icon name="download" size={14} />
      {children}
    </a>
  );
}

function Inspector({
  effects,
  durationSeconds = null,
  applying,
  onApply,
  inputLabel,
  selectedTrackSrc,
  selectedTrackLabel,
  studioParams,
  onStudioChange,
  activeMixTracks,
  error,
  shortfall,
  transcriptJob,
  speakerJob,
  onSpeakerUpdated,
  defaultMix,
  defaultDereverb = true,
  defaultLanguages,
  defaultAudioFormat,
  defaultDialect,
}: InspectorProps) {
  const [mix, setMix] = useState(() =>
    Math.max(0, Math.min(100, Math.round(defaultMix * 100))),
  );
  const [dereverb, setDereverb] = useState(defaultDereverb);

  function applyPreset(preset: EnhancePreset) {
    setMix(preset.mix);
    setDereverb(preset.dereverb);
  }
  const lastTranscribe = latestRun(effects, "transcribe");
  const lastAudioRun = [...effects].reverse().find((run) => {
    const definition = EFFECTS.find((item) => item.name === run.effect);
    return definition?.producesAudio;
  });

  const [languageOverride, setLanguageOverride] = useState<{
    runId: string | undefined;
    value: TranscriptionLanguage[];
  } | null>(null);
  const [dialectOverride, setDialectOverride] = useState<{
    runId: string | undefined;
    value: ArabicDialect;
  } | null>(null);
  const [audioFormatOverride, setAudioFormatOverride] = useState<{
    runId: string | undefined;
    value: AudioFormat;
  } | null>(null);

  const baseLanguages = (() => {
    const fromRun = lastTranscribe?.pipeline_config.transcription_languages;
    if (fromRun && fromRun.length > 0) return fromRun;
    const initial = (defaultLanguages ?? DEFAULT_LANGUAGES).filter(
      (language) => language === "en" || language === "ar",
    );
    return initial.length > 0 ? initial : DEFAULT_LANGUAGES;
  })();
  const languages =
    languageOverride !== null && languageOverride.runId === lastTranscribe?.id
      ? languageOverride.value
      : baseLanguages;

  const dialect =
    dialectOverride !== null && dialectOverride.runId === lastTranscribe?.id
      ? dialectOverride.value
      : (lastTranscribe?.pipeline_config.arabic_dialect ??
        defaultDialect ??
        DEFAULT_ARABIC_DIALECT);

  const runAudioFormat = lastAudioRun?.pipeline_config.audio_format;
  const audioFormat =
    audioFormatOverride !== null && audioFormatOverride.runId === lastAudioRun?.id
      ? audioFormatOverride.value
      : runAudioFormat === "mp3" || runAudioFormat === "wav"
        ? runAudioFormat
        : (defaultAudioFormat ?? DEFAULT_AUDIO_FORMAT);

  function toggleLanguage(language: TranscriptionLanguage) {
    const next = languages.includes(language)
      ? languages.length === 1
        ? languages
        : languages.filter((item) => item !== language)
      : [...languages, language];
    setLanguageOverride({ runId: lastTranscribe?.id, value: next });
  }

  function setDialect(value: ArabicDialect) {
    setDialectOverride({ runId: lastTranscribe?.id, value });
  }

  function setAudioFormat(value: AudioFormat) {
    setAudioFormatOverride({ runId: lastAudioRun?.id, value });
  }

  const roughCut = transcriptJob?.artifacts.find(
    (artifact) => artifact.kind === "rough_cut_md",
  );

  const primaryEffects = EFFECTS.filter(
    (definition) => definition.name === "noise_reduction",
  );
  const enhanceEffects = EFFECTS.filter(
    (definition) => definition.name === "enhance",
  );
  const secondaryEffects = EFFECTS.filter(
    (definition) =>
      definition.name !== "noise_reduction" && definition.name !== "enhance",
  );

  function renderEffectRow(definition: EffectDefinition) {
    const run = latestRun(effects, definition.name);
    const busy = applying === definition.name;
    const locked = busy || applying !== null || running(run);
    return (
      <EffectRow
        key={definition.name}
        definition={definition}
        durationSeconds={durationSeconds}
        run={run}
        busy={busy}
        disabled={locked}
        mix={mix}
        onMix={setMix}
        dereverb={dereverb}
        onDereverb={setDereverb}
        onPreset={applyPreset}
        languages={languages}
        onLanguages={toggleLanguage}
        dialect={dialect}
        onDialect={setDialect}
        onApply={(
          enhanceMix,
          studioSettings,
          languageSettings,
          arabicDialect,
          dereverbSetting,
        ) =>
          onApply(
            definition.name,
            enhanceMix,
            studioSettings,
            languageSettings,
            definition.producesAudio ? audioFormat : undefined,
            arabicDialect,
            dereverbSetting,
          )
        }
      />
    );
  }

  return (
    <aside className="min-w-0 space-y-6 lg:h-full lg:min-h-0 lg:overflow-y-auto lg:overflow-x-hidden lg:overscroll-contain lg:pr-1">
      <section className="min-w-0 rounded-xl border border-outline-variant bg-surface-container p-5">
        <h2 className="text-[15px] font-medium text-on-surface">Inspector</h2>
        <p className="mt-1 text-[12px] leading-5 text-on-surface-variant">
          Effects are non-destructive. Each run reserves credits when it starts
          and adds its output as a muted track.
        </p>

        {shortfall ? (
          <div className="mt-4 rounded-lg border border-error/25 bg-error-container p-3">
            <p className="text-[13px] text-on-error-container">
              Insufficient credits: need {shortfall.required}, have{" "}
              {shortfall.available}.
            </p>
            <p className="mt-1 text-[12px] leading-5 text-on-error-container/80">
              The original project is untouched.{" "}
              <Link
                to="/billing"
                className="font-medium underline underline-offset-4 hover:text-on-error-container"
              >
                Top up credits
              </Link>{" "}
              and apply the effect again.
            </p>
          </div>
        ) : null}

        {error ? (
          <p
            role="alert"
            className="mt-4 rounded-lg border border-error/25 bg-error-container px-3 py-2 text-[13px] text-on-error-container"
          >
            {error}
          </p>
        ) : null}

        <div className="mt-5 rounded-lg border border-outline-variant bg-surface-container-low px-3 py-2.5">
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-[12px] text-on-surface-variant">
              Effects apply to
            </p>
            <p className="min-w-0 truncate text-[12px] font-medium text-on-surface">
              {inputLabel}
            </p>
          </div>
          <p className="mt-1 text-[11px] leading-4 text-on-surface-variant">
            Click a track name in the timeline to change the input.
          </p>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-variant bg-surface-container-low px-3 py-2.5">
          <div className="min-w-0">
            <p className="text-[12px] font-medium text-on-surface">
              Generated audio
            </p>
            <p className="mt-0.5 text-[11px] leading-4 text-on-surface-variant">
              MP3 is small and streams fast. WAV is lossless and larger.
            </p>
          </div>
          <div
            role="group"
            aria-label="Generated audio format"
            className="inline-flex h-8 shrink-0 items-center rounded-full border border-outline-variant p-0.5"
          >
            {AUDIO_FORMATS.map(({ code, label }) => (
              <button
                key={code}
                type="button"
                aria-pressed={audioFormat === code}
                onClick={() => setAudioFormat(code)}
                className={`h-6 rounded-full px-2.5 text-[11px] font-medium transition-colors duration-150 ease-standard ${
                  audioFormat === code
                    ? "bg-primary text-on-primary"
                    : "text-on-surface-variant hover:text-on-surface"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-5">
          {primaryEffects.map(renderEffectRow)}
        </div>
      </section>

      <StudioEffectsPanel
        params={studioParams}
        onChange={onStudioChange}
        trackSrc={selectedTrackSrc}
        trackLabel={selectedTrackLabel}
        mixTracks={activeMixTracks}
      />

      <section
        aria-label="AI enhancement"
        className="min-w-0 rounded-xl border border-outline-variant bg-surface-container p-5"
      >
        <div>
          {enhanceEffects.map(renderEffectRow)}
        </div>
      </section>

      <section className="min-w-0 rounded-xl border border-outline-variant bg-surface-container p-5">
        <div>
          {secondaryEffects.map(renderEffectRow)}
        </div>
      </section>

      <section className="min-w-0 rounded-xl border border-outline-variant bg-surface-container p-5">
        <h2 className="text-[15px] font-medium text-on-surface">
          Transcript &amp; cut
        </h2>
        <p className="mt-1 text-[12px] leading-5 text-on-surface-variant">
          {transcriptJob
            ? "Word-level transcription with timestamps and timecodes. Download SRT captions from the Captions viewer."
            : "Apply Transcribe & rough cut to generate the word-level transcription markdown and captions."}
        </p>

        {roughCut ? (
          <div className="mt-4 flex flex-wrap gap-2">
            <DownloadLink href={roughCut.download_url}>
              ROUGH-CUT.md
            </DownloadLink>
          </div>
        ) : null}

        <div className="mt-5 border-t border-outline-variant pt-5">
          <h3 className="text-[13px] font-medium text-on-surface">
            Speaker roles
          </h3>
          <p className="mb-4 mt-1 text-[12px] leading-5 text-on-surface-variant">
            Feeder lines are removed from the cut. Saving regenerates the cut
            outputs.
          </p>
          {speakerJob ? (
            <SpeakerRoles
              key={speakerJob.id}
              job={speakerJob}
              onUpdated={onSpeakerUpdated}
            />
          ) : (
            <p className="text-[13px] leading-5 text-on-surface-variant">
              Speaker roles appear after transcription finishes.
            </p>
          )}
        </div>
      </section>
    </aside>
  );
}

export default memo(Inspector);

function running(run: Job | null): boolean {
  return run !== null && RUNNING_STATUSES.has(run.status);
}
