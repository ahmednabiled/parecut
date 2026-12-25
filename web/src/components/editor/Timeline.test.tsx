import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import Timeline from "./Timeline";
import type { EditorTrack } from "./types";

const SAMPLE_TRACK: EditorTrack = {
  id: "original",
  label: "Original audio",
  src: "/api/jobs/proj-1/source",
  peaksSrc: "/api/jobs/proj-1/source/peaks",
  kind: "original",
  group: "Source",
};

function renderTimeline(overrides?: Partial<React.ComponentProps<typeof Timeline>>) {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  client.setQueryData(["peaks", SAMPLE_TRACK.peaksSrc], {
    peaks: Array.from({ length: 200 }, (_, i) => Math.abs(Math.sin(i * 0.2))),
  });

  const onSeek = vi.fn();
  const result = render(
    <QueryClientProvider client={client}>
      <Timeline
        tracks={[SAMPLE_TRACK]}
        muted={{}}
        onToggleMute={vi.fn()}
        autoSolo={true}
        onToggleAutoSolo={vi.fn()}
        selectedTrackId="original"
        onSelectTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        duration={120}
        currentTime={30}
        getCurrentTime={() => 30}
        onSeek={onSeek}
        isPlaying={false}
        onTogglePlay={vi.fn()}
        levels={{ left: 0, right: 0 }}
        processing={[]}
        {...overrides}
      />
    </QueryClientProvider>,
  );
  return { ...result, onSeek };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Timeline NLE zoom & horizontal scroll", () => {
  it("zooms in, shows horizontal scrollbar, zooms out, and resets to 1x", async () => {
    renderTimeline();
    const user = userEvent.setup();

    expect(screen.queryByRole("scrollbar", { name: /horizontal scroll/i })).toBeNull();
    expect(screen.getByRole("button", { name: "Zoom out" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reset zoom" })).toHaveTextContent("1×");

    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(screen.getByRole("button", { name: "Reset zoom" })).toHaveTextContent("1.5×");
    expect(screen.getByRole("button", { name: "Zoom out" })).toBeEnabled();
    expect(
      screen.getByRole("scrollbar", { name: /horizontal scroll/i }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Reset zoom" }));
    expect(screen.getByRole("button", { name: "Reset zoom" })).toHaveTextContent("1×");
    expect(screen.queryByRole("scrollbar", { name: /horizontal scroll/i })).toBeNull();
  });

  it("handles Alt+Wheel and Ctrl+Wheel zoom with preventDefault", () => {
    renderTimeline();
    const trackLabel = screen.getByText("Original audio");
    const lane = trackLabel.closest("[class*='overflow-y-auto']")!;

    const altEvent = new WheelEvent("wheel", {
      deltaY: -180,
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    let altAllowed = true;
    act(() => {
      altAllowed = lane.dispatchEvent(altEvent);
    });
    expect(altAllowed).toBe(false);
    expect(screen.getByRole("button", { name: "Reset zoom" })).not.toHaveTextContent("1×");

    const zoomAfterAlt = screen.getByRole("button", { name: "Reset zoom" }).textContent;

    const ctrlEvent = new WheelEvent("wheel", {
      deltaY: -180,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    let ctrlAllowed = true;
    act(() => {
      ctrlAllowed = lane.dispatchEvent(ctrlEvent);
    });
    expect(ctrlAllowed).toBe(false);
    expect(screen.getByRole("button", { name: "Reset zoom" }).textContent).not.toBe(
      zoomAfterAlt,
    );
  });

  it("pans horizontally with Shift+Wheel and updates scrollbar position", () => {
    renderTimeline();
    const trackLabel = screen.getByText("Original audio");
    const lane = trackLabel.closest("[class*='overflow-y-auto']")!;

    // Zoom in first so panning is active
    act(() => {
      lane.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: -400,
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    const scrollbar = screen.getByRole("scrollbar", {
      name: /horizontal scroll/i,
    });
    const beforeValue = Number(scrollbar.getAttribute("aria-valuenow"));

    const shiftWheel = new WheelEvent("wheel", {
      deltaY: 300,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    let shiftAllowed = true;
    act(() => {
      shiftAllowed = lane.dispatchEvent(shiftWheel);
    });
    expect(shiftAllowed).toBe(false);

    const afterValue = Number(scrollbar.getAttribute("aria-valuenow"));
    expect(afterValue).toBeGreaterThan(beforeValue);
  });

  it("seeks accurately within the zoomed viewport when scrubbing", async () => {
    const { onSeek } = renderTimeline({ duration: 100, currentTime: 0, getCurrentTime: () => 0 });
    const user = userEvent.setup();

    const lane = screen
      .getByText("Original audio")
      .closest("[class*='overflow-y-auto']") as HTMLElement;

    vi.spyOn(lane, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 836,
      bottom: 200,
      width: 836,
      height: 200,
      toJSON: () => ({}),
    });

    // Zoom in twice (1 -> 1.5 -> 2.25x) anchored at playhead 0s (so visible window is [0, 44.44s])
    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    await user.click(screen.getByRole("button", { name: "Zoom in" }));

    // Clicking halfway along usable width (36 + 400 = 436px) should seek to ~22.22s, not 50s
    fireEvent.pointerDown(lane, { button: 0, clientX: 436, pointerId: 1 });
    expect(onSeek).toHaveBeenCalledTimes(1);
    const seekTime = onSeek.mock.calls[0][0] as number;
    expect(seekTime).toBeGreaterThan(20);
    expect(seekTime).toBeLessThan(25);
  });
});

describe("Timeline NLE multi-select and stem merging", () => {
  const DENOISED_TRACK: EditorTrack = {
    id: "art-clean",
    label: "Denoised Audio (DeepFilterNet3)",
    src: "/api/jobs/run-1/artifacts/art-clean/content",
    peaksSrc: "/api/jobs/run-1/artifacts/art-clean/peaks",
    kind: "audio",
    group: "Noise reduction",
  };
  const ENHANCED_TRACK: EditorTrack = {
    id: "art-enhance",
    label: "AI Enhanced Audio (Sidon 48 kHz)",
    src: "/api/jobs/run-2/artifacts/art-enhance/content",
    peaksSrc: "/api/jobs/run-2/artifacts/art-enhance/peaks",
    kind: "audio",
    group: "AI enhancement",
  };

  function mockRect(
    el: Element,
    top: number,
    height: number,
    left = 0,
    width = 800,
  ) {
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
      x: left,
      y: top,
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      toJSON: () => ({}),
    });
  }

  it("omits duplicate inline track volume sliders and supports rectangular marquee select + merge", async () => {
    const onAuditionMergeTracks = vi.fn();
    const onMergeTracks = vi.fn(async () => undefined);

    const { container } = renderTimeline({
      tracks: [SAMPLE_TRACK, DENOISED_TRACK, ENHANCED_TRACK],
      selectedTrackId: "original",
      onAuditionMergeTracks,
      onMergeTracks,
    });
    const user = userEvent.setup();

    // No inline per-track volume sliders exist on the timeline (volume lives in Inspector Studio effects).
    expect(screen.queryByRole("slider", { name: /volume for/i })).toBeNull();
    expect(screen.queryByRole("region", { name: "Merge stems" })).toBeNull();

    const lane = screen
      .getByText("Original audio")
      .closest("[class*='overflow-y-auto']") as HTMLElement;
    const origRow = container.querySelector('[data-track-row="original"]')!;
    const cleanRow = container.querySelector('[data-track-row="art-clean"]')!;
    const enhanceRow = container.querySelector(
      '[data-track-row="art-enhance"]',
    )!;

    mockRect(lane, 0, 260, 0, 800);
    mockRect(origRow, 20, 48, 0, 800);
    mockRect(cleanRow, 80, 48, 0, 800);
    mockRect(enhanceRow, 140, 48, 0, 800);

    // Drag a rectangular marquee box across Denoised + AI Enhanced (skipping Original).
    fireEvent.pointerDown(lane, {
      button: 0,
      clientX: 120,
      clientY: 90,
      pointerId: 1,
    });
    fireEvent.pointerMove(lane, {
      button: 0,
      clientX: 460,
      clientY: 165,
      pointerId: 1,
    });

    expect(screen.getByTestId("marquee-box")).toBeInTheDocument();

    fireEvent.pointerUp(lane, {
      button: 0,
      clientX: 460,
      clientY: 165,
      pointerId: 1,
    });

    expect(screen.queryByTestId("marquee-box")).toBeNull();
    expect(
      screen.getByRole("region", { name: "Merge stems" }),
    ).toBeInTheDocument();
    expect(screen.getByText("2 stems selected")).toBeInTheDocument();

    // Original track should NOT remain highlighted while only Denoised + AI Enhanced are selected.
    expect(
      screen.getByRole("button", { name: /use original audio/i }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByRole("button", { name: /use denoised audio/i }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: /use ai enhanced audio/i }),
    ).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByRole("button", { name: "Audition mix" }));
    expect(onAuditionMergeTracks).toHaveBeenCalledWith([
      "art-clean",
      "art-enhance",
    ]);

    const nameInput = screen.getByLabelText("Merged track name");
    await user.type(nameInput, "Custom Vocal Blend");

    await user.click(screen.getByRole("button", { name: "Merge stems" }));
    expect(onMergeTracks).toHaveBeenCalledWith(
      ["art-clean", "art-enhance"],
      "Custom Vocal Blend",
    );
  });

  it("supports Ctrl+Click, Shift+Click range select, and Escape to clear", async () => {
    const onMergeTracks = vi.fn(async () => undefined);

    const { container } = renderTimeline({
      tracks: [SAMPLE_TRACK, DENOISED_TRACK, ENHANCED_TRACK],
      selectedTrackId: "original",
      onMergeTracks,
    });

    // Ctrl+Click directly on the AI Enhanced track row adds it alongside Original.
    const enhanceRow = container.querySelector(
      '[data-track-row="art-enhance"]',
    ) as HTMLElement;
    fireEvent.pointerDown(enhanceRow, {
      button: 0,
      ctrlKey: true,
      clientX: 300,
      clientY: 150,
      pointerId: 2,
    });
    expect(screen.getByText("2 stems selected")).toBeInTheDocument();

    // Escape clears multi-selection.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Merge stems" })).toBeNull();

    // Shift+Click on AI Enhanced range-selects all 3 tracks from Original to AI Enhanced.
    fireEvent.click(
      screen.getByRole("button", { name: /use ai enhanced audio/i }),
      { shiftKey: true },
    );
    expect(screen.getByText("3 stems selected")).toBeInTheDocument();
  });
});
