import { describe, expect, it } from "vitest";
import type { PipelineConfig } from "../api/types";
import { DEFAULT_LANGUAGES, DEFAULT_STUDIO } from "./effects";
import {
  ceilMinutes,
  estimateCredits,
  estimateEffectCredits,
  estimatePipelineCredits,
  formatCredits,
  validatePipeline,
} from "./credits";

const complete: PipelineConfig = {
  noise_reduction: true,
  enhance: true,
  dereverb: true,
  enhance_mix: 0.8,
  studio_chain: DEFAULT_STUDIO,
  separate_music: true,
  separate_speakers: true,
  transcribe: true,
  rough_cut: true,
  transcription_languages: DEFAULT_LANGUAGES,
  arabic_dialect: "auto",
  audio_format: "mp3",
};

describe("estimateCredits", () => {
  it("rounds up to whole minutes with a one-minute floor", () => {
    expect(estimateCredits(null)).toBe(1);
    expect(estimateCredits(2)).toBe(1);
    expect(estimateCredits(61)).toBe(2);
    expect(ceilMinutes(0)).toBe(1);
  });
});

describe("estimateEffectCredits", () => {
  it("calculates compute-weighted credits per effect and duration", () => {
    expect(estimateEffectCredits(60, "noise_reduction")).toBe(1);
    expect(estimateEffectCredits(125, "noise_reduction")).toBe(3);

    expect(estimateEffectCredits(60, "separate_music")).toBe(2);
    expect(estimateEffectCredits(60, "separate_speakers")).toBe(2);

    expect(
      estimateEffectCredits(60, "transcribe", { languages: ["en"] }),
    ).toBe(2);
    expect(
      estimateEffectCredits(60, "transcribe", { languages: ["en", "ar"] }),
    ).toBe(3);

    expect(estimateEffectCredits(60, "enhance", { dereverb: false })).toBe(3);
    expect(estimateEffectCredits(60, "enhance", { dereverb: true })).toBe(4);
    expect(estimateEffectCredits(600, "enhance", { dereverb: true })).toBe(40);
  });
});

describe("estimatePipelineCredits", () => {
  it("sums all enabled pipeline stages", () => {
    expect(estimatePipelineCredits(60, complete)).toBe(11);
    expect(
      estimatePipelineCredits(120, { ...complete, dereverb: false }),
    ).toBe(20);
  });
});

describe("formatCredits", () => {
  it("formats whole and fractional credit values cleanly", () => {
    expect(formatCredits(100)).toBe("100");
    expect(formatCredits(24.5)).toBe("24.5");
  });
});

describe("validatePipeline", () => {
  it("rejects rough cut without transcription", () => {
    expect(
      validatePipeline({ ...complete, transcribe: false, rough_cut: true }),
    ).toBe("Rough cut needs transcription enabled.");
    expect(validatePipeline(complete)).toBeNull();
  });
});
