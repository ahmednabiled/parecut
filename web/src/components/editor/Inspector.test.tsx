import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_STUDIO,
  DEFAULT_STUDIO_PARAMS,
  STUDIO_PRESETS,
} from "../../lib/effects";
import type { MixTrackInput, RealtimeStudioParams } from "../../lib/studioDsp";
import Inspector from "./Inspector";
import type { ActiveMixTrack } from "./StudioEffectsPanel";

const renderStudioWavMock = vi.fn<
  (audioUrl: string, params: RealtimeStudioParams) => Promise<Blob>
>();
const renderMixWavMock = vi.fn<(tracks: MixTrackInput[]) => Promise<Blob>>();

vi.mock("../../lib/studioDsp", () => ({
  renderStudioWav: (...args: [string, RealtimeStudioParams]) =>
    renderStudioWavMock(...args),
  renderMixWav: (...args: [MixTrackInput[]]) => renderMixWavMock(...args),
}));

beforeEach(() => {
  renderStudioWavMock.mockReset();
  renderMixWavMock.mockReset();
});

function renderInspector(
  onApply = vi.fn(),
  options?: {
    durationSeconds?: number | null;
    shortfall?: { required: number; available: number } | null;
    initialStudio?: RealtimeStudioParams;
    selectedTrackSrc?: string | null;
    selectedTrackLabel?: string;
    activeMixTracks?: ActiveMixTrack[];
  },
) {
  function Harness() {
    const [studioParams, setStudioParams] = useState<RealtimeStudioParams>(
      options?.initialStudio ?? DEFAULT_STUDIO_PARAMS,
    );
    return (
      <MemoryRouter>
        <Inspector
          effects={[]}
          durationSeconds={options?.durationSeconds ?? 60}
          applying={null}
          onApply={onApply}
          inputLabel={options?.selectedTrackLabel ?? "Original audio"}
          selectedTrackSrc={
            options?.selectedTrackSrc === undefined
              ? "/api/jobs/proj-1/source"
              : options.selectedTrackSrc
          }
          selectedTrackLabel={options?.selectedTrackLabel ?? "Original audio"}
          studioParams={studioParams}
          onStudioChange={setStudioParams}
          activeMixTracks={options?.activeMixTracks}
          error={null}
          shortfall={options?.shortfall ?? null}
          transcriptJob={null}
          speakerJob={null}
          onSpeakerUpdated={() => {}}
          defaultMix={0.8}
          defaultLanguages={["en"]}
          defaultAudioFormat="mp3"
          defaultDialect="auto"
        />
      </MemoryRouter>
    );
  }
  render(<Harness />);
  return onApply;
}

describe("Inspector audio output", () => {
  it("defaults to standard mp3", () => {
    renderInspector();
    expect(
      screen.getByRole("button", { name: "Standard (MP3)" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("sends lossless wav with the applied effect", async () => {
    const onApply = renderInspector();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Lossless (WAV)" }));
    await user.click(
      screen.getByRole("button", { name: /apply enhancement.*4 cr/i }),
    );

    const args = onApply.mock.calls[0];
    expect(args[0]).toBe("enhance");
    expect(args[4]).toBe("wav");
  });

  it("toggles transcription languages and updates credit cost", async () => {
    const onApply = renderInspector(vi.fn(), { durationSeconds: 120 });
    const user = userEvent.setup();

    expect(
      screen.getByRole("button", { name: /transcribe.*4 cr/i }),
    ).toBeInTheDocument();

    const arabic = screen.getByRole("button", { name: "Arabic" });
    expect(arabic).toHaveAttribute("aria-pressed", "false");

    await user.click(arabic);
    expect(arabic).toHaveAttribute("aria-pressed", "true");

    await user.click(
      screen.getByRole("button", { name: /transcribe.*6 cr/i }),
    );

    const args = onApply.mock.calls[0];
    expect(args[0]).toBe("transcribe");
    expect(args[3]).toEqual(["en", "ar"]);
  });

  it("sends the selected Arabic dialect with transcription", async () => {
    const onApply = renderInspector();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Arabic" }));
    const egyptian = screen.getByRole("button", { name: "Egyptian" });
    expect(egyptian).toHaveAttribute("aria-pressed", "false");

    await user.click(egyptian);
    expect(egyptian).toHaveAttribute("aria-pressed", "true");

    await user.click(
      screen.getByRole("button", { name: /transcribe.*3 cr/i }),
    );

    const args = onApply.mock.calls[0];
    expect(args[0]).toBe("transcribe");
    expect(args[5]).toBe("egyptian");
  });

  it("links only ROUGH-CUT.md in Transcript & cut and hides SRT/VTT", () => {
    const transcriptJob = {
      id: "run-1",
      parent_job_id: "proj-1",
      effect: "transcribe" as const,
      status: "completed" as const,
      source_filename: "clip.wav",
      source_url: "/api/jobs/run-1/source",
      source_peaks_url: "/api/jobs/run-1/source/peaks",
      source_artifact_id: null,
      duration_seconds: 10,
      sample_rate: 48000,
      fps: "25",
      pipeline_config: {
        noise_reduction: false,
        enhance: false,
        enhance_mix: 0.8,
        studio_chain: DEFAULT_STUDIO,
        separate_music: false,
        separate_speakers: false,
        transcribe: true,
        rough_cut: true,
        transcription_languages: ["en" as const],
        arabic_dialect: "auto" as const,
        audio_format: "mp3" as const,
      },
      speaker_roles: {},
      stage_states: {},
      error_code: null,
      created_at: "2026-11-20T00:00:00Z",
      started_at: null,
      completed_at: null,
      artifacts: [
        {
          id: "before-srt",
          kind: "transcript_before",
          label: "Transcript (Before Cut)",
          format: "srt",
          size_bytes: 10,
          download_url: "/api/jobs/run-1/artifacts/before-srt/download",
          content_url: "/api/jobs/run-1/artifacts/before-srt/content",
          peaks_url: "/api/jobs/run-1/artifacts/before-srt/peaks",
        },
        {
          id: "after-srt",
          kind: "transcript_after",
          label: "Transcript (After Cut)",
          format: "srt",
          size_bytes: 10,
          download_url: "/api/jobs/run-1/artifacts/after-srt/download",
          content_url: "/api/jobs/run-1/artifacts/after-srt/content",
          peaks_url: "/api/jobs/run-1/artifacts/after-srt/peaks",
        },
        {
          id: "before-vtt",
          kind: "transcript_before",
          label: "Transcript (Before Cut)",
          format: "vtt",
          size_bytes: 10,
          download_url: "/api/jobs/run-1/artifacts/before-vtt/download",
          content_url: "/api/jobs/run-1/artifacts/before-vtt/content",
          peaks_url: "/api/jobs/run-1/artifacts/before-vtt/peaks",
        },
        {
          id: "after-vtt",
          kind: "transcript_after",
          label: "Transcript (After Cut)",
          format: "vtt",
          size_bytes: 10,
          download_url: "/api/jobs/run-1/artifacts/after-vtt/download",
          content_url: "/api/jobs/run-1/artifacts/after-vtt/content",
          peaks_url: "/api/jobs/run-1/artifacts/after-vtt/peaks",
        },
        {
          id: "rough-cut",
          kind: "rough_cut_md",
          label: "ROUGH-CUT.md",
          format: "md",
          size_bytes: 20,
          download_url: "/api/jobs/run-1/artifacts/rough-cut/download",
          content_url: "/api/jobs/run-1/artifacts/rough-cut/content",
          peaks_url: "/api/jobs/run-1/artifacts/rough-cut/peaks",
        },
      ],
    };

    render(
      <MemoryRouter>
        <Inspector
          effects={[]}
          applying={null}
          onApply={vi.fn()}
          inputLabel="Original audio"
          selectedTrackSrc="/api/jobs/proj-1/source"
          selectedTrackLabel="Original audio"
          studioParams={DEFAULT_STUDIO_PARAMS}
          onStudioChange={vi.fn()}
          error={null}
          shortfall={null}
          transcriptJob={transcriptJob}
          speakerJob={null}
          onSpeakerUpdated={() => {}}
          defaultMix={0.8}
          defaultLanguages={["en"]}
          defaultAudioFormat="mp3"
          defaultDialect="auto"
        />
      </MemoryRouter>,
    );

    expect(screen.getByRole("link", { name: "ROUGH-CUT.md" })).toHaveAttribute(
      "href",
      "/api/jobs/run-1/artifacts/rough-cut/download",
    );
    expect(screen.queryByRole("link", { name: "SRT" })).toBeNull();
    expect(screen.queryByRole("link", { name: "VTT" })).toBeNull();
  });

  it("applies the Heavy Echo AI enhancement preset without sending studio params", async () => {
    const onApply = renderInspector();
    const user = userEvent.setup();

    const enhanceGroup = screen.getByRole("group", {
      name: "Enhancement preset",
    });
    const heavyEcho = within(enhanceGroup).getByRole("button", {
      name: "Heavy Echo",
    });
    await user.click(heavyEcho);
    expect(heavyEcho).toHaveAttribute("aria-pressed", "true");

    await user.click(
      screen.getByRole("button", { name: /apply enhancement.*4 cr/i }),
    );

    const args = onApply.mock.calls[0];
    expect(args[0]).toBe("enhance");
    expect(args[1]).toBe(0.85);
    expect(args[2]).toBeUndefined();
    expect(args[6]).toBe(true);
  });

  it("reduces enhance credit cost when room echo removal is unchecked", async () => {
    const onApply = renderInspector();
    const user = userEvent.setup();

    const checkbox = screen.getByRole("checkbox", {
      name: /remove room echo/i,
    });
    expect(checkbox).toBeChecked();
    await user.click(checkbox);
    expect(checkbox).not.toBeChecked();

    await user.click(
      screen.getByRole("button", { name: /apply enhancement.*3 cr/i }),
    );

    const args = onApply.mock.calls[0];
    expect(args[0]).toBe("enhance");
    expect(args[2]).toBeUndefined();
    expect(args[6]).toBe(false);
  });

  it("links to billing when credits are insufficient", () => {
    renderInspector(vi.fn(), {
      shortfall: { required: 4, available: 1 },
    });
    expect(
      screen.getByRole("link", { name: /top up credits/i }),
    ).toHaveAttribute("href", "/billing");
  });

  it("labels AI enhancement separately from Studio effects", () => {
    renderInspector();

    const noise = screen.getByRole("heading", { name: "Noise reduction" });
    const studio = screen.getByRole("heading", { name: "Studio effects" });
    const enhance = screen.getByRole("heading", { name: "AI enhancement" });
    const music = screen.getByRole("heading", { name: "Music separation" });

    const noiseSection = noise.closest("section");
    const studioSection = screen.getByRole("region", { name: "Studio effects" });
    const enhanceSection = enhance.closest("section");
    const musicSection = music.closest("section");

    expect(noiseSection).not.toBeNull();
    expect(enhanceSection).not.toBeNull();
    expect(musicSection).not.toBeNull();
    expect(studioSection).not.toBe(noiseSection);
    expect(studioSection).not.toBe(enhanceSection);
    expect(enhanceSection).not.toBe(musicSection);
    expect(studioSection.previousElementSibling).toBe(noiseSection);
    expect(studioSection.nextElementSibling).toBe(enhanceSection);
    expect(enhanceSection?.nextElementSibling).toBe(musicSection);

    expect(noise.compareDocumentPosition(studio)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(studio.compareDocumentPosition(enhance)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(screen.queryByText(/studio polish/i)).toBeNull();
  });
});

describe("Studio effects panel", () => {
  it("starts collapsed and off, switches presets, toggles bypass, and resets", async () => {
    renderInspector();
    const user = userEvent.setup();

    const toggle = screen.getByRole("switch", {
      name: /enable studio effects/i,
    });
    expect(toggle).toHaveAttribute("aria-checked", "false");

    const expand = screen.getByRole("button", { name: /studio effects/i });
    expect(expand).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("group", { name: "Studio preset" })).toBeNull();

    await user.click(expand);
    expect(expand).toHaveAttribute("aria-expanded", "true");

    const studioGroup = screen.getByRole("group", { name: "Studio preset" });
    const broadcast = within(studioGroup).getByRole("button", {
      name: "Broadcast",
    });
    await user.click(broadcast);
    expect(broadcast).toHaveAttribute("aria-pressed", "true");
    expect(toggle).toHaveAttribute("aria-checked", "true");

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "false");

    await user.click(within(studioGroup).getByRole("button", { name: "Flat" }));
    expect(toggle).toHaveAttribute("aria-checked", "false");

    await user.click(
      within(studioGroup).getByRole("button", { name: "Podcast Warm" }),
    );
    expect(toggle).toHaveAttribute("aria-checked", "true");

    await user.click(screen.getByRole("button", { name: "Reset" }));
    expect(toggle).toHaveAttribute("aria-checked", "false");

    const releaseSlider = screen.getByLabelText("Compressor release");
    expect(releaseSlider).toHaveAttribute("max", "1000");
  });

  it("exports a studio WAV and shows errors if rendering fails", async () => {
    const broadcastPreset = STUDIO_PRESETS.find((p) => p.id === "broadcast")!;
    renderStudioWavMock.mockResolvedValueOnce(
      new Blob(["wav"], { type: "audio/wav" }),
    );
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const createObjectURL = vi.fn(() => "blob:studio-wav");
    const revokeObjectURL = vi.fn();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    try {
      renderInspector(vi.fn(), {
        initialStudio: broadcastPreset.params,
        selectedTrackSrc: "/api/jobs/proj-1/source",
        selectedTrackLabel: "Original audio",
      });
      const user = userEvent.setup();

      await user.click(screen.getByRole("button", { name: /studio effects/i }));
      await user.click(screen.getByRole("button", { name: "Export WAV" }));
      await waitFor(() => {
        expect(renderStudioWavMock).toHaveBeenCalledWith(
          "/api/jobs/proj-1/source",
          broadcastPreset.params,
        );
        expect(createObjectURL).toHaveBeenCalledTimes(1);
        expect(clickSpy).toHaveBeenCalledTimes(1);
        expect(
          screen.getByRole("button", { name: "Export WAV" }),
        ).toBeEnabled();
      });
      const clickedAnchor = clickSpy.mock.instances[0] as HTMLAnchorElement;
      expect(clickedAnchor.download).toBe("original-audio-studio.wav");

      renderStudioWavMock.mockRejectedValueOnce(new Error("Decode failed"));
      await user.click(screen.getByRole("button", { name: "Export WAV" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Decode failed",
      );
    } finally {
      clickSpy.mockRestore();
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }
  });

  it("shows track-scoped status and exports a multi-track mix when 2+ tracks are unmuted", async () => {
    const broadcastPreset = STUDIO_PRESETS.find((p) => p.id === "broadcast")!;
    const mixTracks: ActiveMixTrack[] = [
      {
        id: "t-clean",
        label: "Denoised Audio",
        src: "/api/jobs/run-1/artifacts/a1/content",
        params: { ...DEFAULT_STUDIO_PARAMS, enabled: true, gain_db: -4 },
      },
      {
        id: "t-enhance",
        label: "AI Enhanced Audio",
        src: "/api/jobs/run-2/artifacts/a2/content",
        params: { ...broadcastPreset.params, gain_db: -2 },
      },
    ];
    renderMixWavMock.mockResolvedValueOnce(
      new Blob(["mix-wav"], { type: "audio/wav" }),
    );
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:mix-wav");
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    try {
      renderInspector(vi.fn(), {
        initialStudio: mixTracks[1].params,
        selectedTrackSrc: mixTracks[1].src,
        selectedTrackLabel: "AI Enhanced Audio",
        activeMixTracks: mixTracks,
      });
      const user = userEvent.setup();

      expect(
        screen.getByText(/active on ai enhanced audio/i),
      ).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /studio effects/i }));
      await user.click(
        screen.getByRole("button", { name: "Export mix (2)" }),
      );
      await waitFor(() => {
        expect(renderMixWavMock).toHaveBeenCalledWith(mixTracks);
        expect(clickSpy).toHaveBeenCalledTimes(1);
      });
      const clickedAnchor = clickSpy.mock.instances[0] as HTMLAnchorElement;
      expect(clickedAnchor.download).toBe("parecut-mix.wav");
    } finally {
      clickSpy.mockRestore();
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }
  });
});
