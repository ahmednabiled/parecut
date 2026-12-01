import type {
  EffectName,
  PipelineConfig,
  TranscriptionLanguage,
} from "../api/types";

export function ceilMinutes(durationSeconds: number | null | undefined): number {
  if (durationSeconds === null || durationSeconds === undefined || durationSeconds <= 0) {
    return 1;
  }
  return Math.max(1, Math.ceil(durationSeconds / 60));
}

export function estimateCredits(durationSeconds: number | null): number {
  return ceilMinutes(durationSeconds);
}

export function estimateEffectCredits(
  durationSeconds: number | null | undefined,
  effect: EffectName,
  options?: {
    dereverb?: boolean;
    languages?: TranscriptionLanguage[];
  },
): number {
  const minutes = ceilMinutes(durationSeconds);
  let rate = 1;
  switch (effect) {
    case "noise_reduction":
      rate = 1;
      break;
    case "separate_music":
    case "separate_speakers":
      rate = 2;
      break;
    case "transcribe":
      rate = (options?.languages?.length ?? 1) > 1 ? 3 : 2;
      break;
    case "enhance":
      rate = options?.dereverb !== false ? 4 : 3;
      break;
  }
  return rate * minutes;
}

export function estimatePipelineCredits(
  durationSeconds: number | null | undefined,
  config: PipelineConfig,
): number {
  let perMinute = 0;
  if (config.noise_reduction) perMinute += 1;
  if (config.enhance) perMinute += config.dereverb !== false ? 4 : 3;
  if (config.separate_music) perMinute += 2;
  if (config.separate_speakers) perMinute += 2;
  if (config.transcribe) {
    perMinute += config.transcription_languages.length > 1 ? 3 : 2;
  }
  if (perMinute === 0) return 0;
  return perMinute * ceilMinutes(durationSeconds);
}

export function formatCredits(value: number): string {
  return Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1);
}

export function validatePipeline(config: PipelineConfig): string | null {
  if (config.rough_cut && !config.transcribe) {
    return "Rough cut needs transcription enabled.";
  }
  return null;
}
