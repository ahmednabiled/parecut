import type {
  ArabicDialect,
  AudioFormat,
  EffectName,
  Job,
  StudioChain,
  TranscriptionLanguage,
} from "../api/types";
import type { RealtimeStudioParams } from "./studioDsp";

export const DEFAULT_LANGUAGES: TranscriptionLanguage[] = ["en"];
export const DEFAULT_AUDIO_FORMAT: AudioFormat = "mp3";
export const DEFAULT_ARABIC_DIALECT: ArabicDialect = "auto";

export const AUDIO_FORMATS: { code: AudioFormat; label: string }[] = [
  { code: "mp3", label: "Standard (MP3)" },
  { code: "wav", label: "Lossless (WAV)" },
];

export const TRANSCRIPTION_LANGUAGES: {
  code: TranscriptionLanguage;
  label: string;
}[] = [
  { code: "en", label: "English" },
  { code: "ar", label: "Arabic" },
];

export const ARABIC_DIALECTS: {
  code: ArabicDialect;
  label: string;
}[] = [
  { code: "auto", label: "Auto" },
  { code: "msa", label: "Standard (MSA)" },
  { code: "egyptian", label: "Egyptian" },
  { code: "gulf", label: "Gulf" },
  { code: "levantine", label: "Levantine" },
  { code: "maghrebi", label: "Maghrebi" },
  { code: "iraqi", label: "Iraqi" },
];

export const DEFAULT_STUDIO: StudioChain & { gain_db: number } = {
  enabled: false,
  gain_db: 0,
  highpass_hz: 75,
  gate_enabled: true,
  gate_threshold_db: -40,
  gate_range_db: -12,
  gate_ratio: 2,
  body_db: 2,
  mud_db: -2,
  presence_db: 1.5,
  deesser: 0.35,
  compressor_threshold_db: -18,
  compressor_ratio: 2.5,
  compressor_attack_ms: 15,
  compressor_release_ms: 150,
  limiter_db: -1,
  loudness_lufs: -16,
};

export const DEFAULT_STUDIO_PARAMS: RealtimeStudioParams = {
  enabled: DEFAULT_STUDIO.enabled,
  gain_db: DEFAULT_STUDIO.gain_db,
  highpass_hz: DEFAULT_STUDIO.highpass_hz,
  body_db: DEFAULT_STUDIO.body_db,
  mud_db: DEFAULT_STUDIO.mud_db,
  presence_db: DEFAULT_STUDIO.presence_db,
  deesser: DEFAULT_STUDIO.deesser,
  compressor_threshold_db: DEFAULT_STUDIO.compressor_threshold_db,
  compressor_ratio: DEFAULT_STUDIO.compressor_ratio,
  compressor_attack_ms: DEFAULT_STUDIO.compressor_attack_ms,
  compressor_release_ms: DEFAULT_STUDIO.compressor_release_ms,
  limiter_db: DEFAULT_STUDIO.limiter_db,
};

export interface StudioPreset {
  id: "flat" | "natural" | "broadcast" | "podcast_warm" | "heavy_echo";
  label: string;
  params: RealtimeStudioParams;
}

export const STUDIO_PRESETS: StudioPreset[] = [
  {
    id: "flat",
    label: "Flat",
    params: {
      enabled: false,
      gain_db: 0,
      highpass_hz: 20,
      body_db: 0,
      mud_db: 0,
      presence_db: 0,
      deesser: 0,
      compressor_threshold_db: 0,
      compressor_ratio: 1,
      compressor_attack_ms: 10,
      compressor_release_ms: 100,
      limiter_db: 0,
    },
  },
  {
    id: "natural",
    label: "Natural",
    params: {
      enabled: true,
      gain_db: 0,
      highpass_hz: 75,
      body_db: 1.5,
      mud_db: -1.5,
      presence_db: 1,
      deesser: 0.25,
      compressor_threshold_db: -18,
      compressor_ratio: 2,
      compressor_attack_ms: 15,
      compressor_release_ms: 150,
      limiter_db: -1,
    },
  },
  {
    id: "broadcast",
    label: "Broadcast",
    params: {
      enabled: true,
      gain_db: 1,
      highpass_hz: 80,
      body_db: 2,
      mud_db: -2.5,
      presence_db: 2.5,
      deesser: 0.4,
      compressor_threshold_db: -20,
      compressor_ratio: 3.5,
      compressor_attack_ms: 8,
      compressor_release_ms: 120,
      limiter_db: -1,
    },
  },
  {
    id: "podcast_warm",
    label: "Podcast Warm",
    params: {
      enabled: true,
      gain_db: 0.5,
      highpass_hz: 65,
      body_db: 3,
      mud_db: -1.5,
      presence_db: 1,
      deesser: 0.3,
      compressor_threshold_db: -19,
      compressor_ratio: 3,
      compressor_attack_ms: 12,
      compressor_release_ms: 160,
      limiter_db: -1,
    },
  },
  {
    id: "heavy_echo",
    label: "Heavy Echo",
    params: {
      enabled: true,
      gain_db: 0,
      highpass_hz: 90,
      body_db: 1.5,
      mud_db: -3,
      presence_db: 2,
      deesser: 0.45,
      compressor_threshold_db: -22,
      compressor_ratio: 3.5,
      compressor_attack_ms: 10,
      compressor_release_ms: 140,
      limiter_db: -1,
    },
  },
];

export interface EnhancePreset {
  id: "natural" | "broadcast" | "heavy_echo";
  label: string;
  mix: number;
  dereverb: boolean;
}

export const ENHANCE_PRESETS: EnhancePreset[] = [
  {
    id: "natural",
    label: "Natural",
    mix: 65,
    dereverb: true,
  },
  {
    id: "broadcast",
    label: "Broadcast",
    mix: 75,
    dereverb: true,
  },
  {
    id: "heavy_echo",
    label: "Heavy Echo",
    mix: 85,
    dereverb: true,
  },
];

export interface EffectDefinition {
  name: EffectName;
  label: string;
  action: string;
  description: string;
  producesAudio: boolean;
}

export const EFFECTS: EffectDefinition[] = [
  {
    name: "noise_reduction",
    label: "Noise reduction",
    action: "Apply denoise",
    description:
      "DeepFilterNet3 removes background hiss, hum, and room noise without altering or rebuilding a good mic.",
    producesAudio: true,
  },
  {
    name: "enhance",
    label: "AI enhancement",
    action: "Apply enhancement",
    description:
      "Standalone studio chain: removes noise and room echo, restores 48 kHz voice clarity with Sidon, and finishes with warm condenser-mic voicing.",
    producesAudio: true,
  },
  {
    name: "separate_music",
    label: "Music separation",
    action: "Split music",
    description:
      "Demucs separates the music bed from dialogue so you can keep or drop it.",
    producesAudio: true,
  },
  {
    name: "separate_speakers",
    label: "Speaker separation",
    action: "Split speakers",
    description:
      "Gates each detected voice into its own synchronized stem.",
    producesAudio: true,
  },
  {
    name: "transcribe",
    label: "Transcribe & rough cut",
    action: "Transcribe",
    description:
      "Speaker-attributed captions plus a cut plan for feeder lines, false starts, retakes, and dead air.",
    producesAudio: false,
  },
];

export const AUDIO_KINDS = new Set([
  "cleaned_audio",
  "enhanced_audio",
  "merged_audio",
  "stem_music",
  "stem_dialogue",
  "stem_speaker",
]);

export const RUNNING_STATUSES = new Set(["queued", "running"]);

export function effectLabel(effect: EffectName | null | undefined): string {
  return EFFECTS.find((item) => item.name === effect)?.label ?? "Effect";
}

export function latestRun(effects: Job[], effect: EffectName): Job | null {
  for (let index = effects.length - 1; index >= 0; index -= 1) {
    if (effects[index].effect === effect) {
      return effects[index];
    }
  }
  return null;
}
