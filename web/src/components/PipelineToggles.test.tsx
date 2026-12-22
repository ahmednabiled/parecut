import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { PipelineConfig } from "../api/types";
import { DEFAULT_LANGUAGES, DEFAULT_STUDIO } from "../lib/effects";
import PipelineToggles from "./PipelineToggles";

const complete: PipelineConfig = {
  noise_reduction: true,
  enhance: true,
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

describe("PipelineToggles", () => {
  it("clears rough cut when transcription is disabled", async () => {
    const onChange = vi.fn();
    render(<PipelineToggles config={complete} onChange={onChange} />);

    await userEvent.click(
      screen.getByRole("checkbox", { name: /^transcription/i }),
    );

    expect(onChange).toHaveBeenCalledWith({
      ...complete,
      transcribe: false,
      rough_cut: false,
    });
  });

  it("labels enhance stage as AI enhancement", () => {
    render(<PipelineToggles config={complete} onChange={() => {}} />);

    expect(
      screen.getByRole("checkbox", { name: /^ai enhancement/i }),
    ).toBeChecked();
  });

  it("renders studio effects after noise reduction, off by default, and toggles studio_chain.enabled", async () => {
    const onChange = vi.fn();
    render(<PipelineToggles config={complete} onChange={onChange} />);

    const noise = screen.getByRole("checkbox", { name: /^noise reduction/i });
    const studio = screen.getByRole("checkbox", { name: /^studio effects/i });
    const enhance = screen.getByRole("checkbox", { name: /^ai enhancement/i });

    expect(studio).not.toBeChecked();
    expect(noise.compareDocumentPosition(studio)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(studio.compareDocumentPosition(enhance)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );

    await userEvent.click(studio);

    expect(onChange).toHaveBeenCalledWith({
      ...complete,
      studio_chain: {
        ...complete.studio_chain,
        enabled: true,
      },
    });
  });

  it("disables rough cut while transcription is off", () => {
    render(
      <PipelineToggles
        config={{ ...complete, transcribe: false, rough_cut: false }}
        onChange={() => {}}
      />,
    );

    expect(
      screen.getByRole("checkbox", { name: /^rough-cut plan/i }),
    ).toBeDisabled();
  });
});
