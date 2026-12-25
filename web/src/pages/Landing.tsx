import { useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/useAuth";
import CreditAmount from "../components/CreditAmount";
import Icon from "../components/Icon";
import LaunchFilm from "../components/LaunchFilm";

type FlowBranch = "all" | "restore" | "separate" | "cut";

const PIPELINE_STAGES = [
  {
    step: "01",
    name: "Noise reduction",
    engine: "DeepFilterNet3",
    detail:
      "Suppresses room tone, HVAC hum, and handling noise while preserving natural vocal transients.",
  },
  {
    step: "02",
    name: "De-Reverb & studio enhance",
    engine: "UVR + Sidon 48 kHz + Condenser chain",
    detail:
      "Standalone studio chain: removes noise and room echo with UVR De-Reverb, restores full-band 48 kHz multilingual speech with Sidon v0.1, and finishes with warm condenser-mic voicing and two-pass loudnorm.",
  },
  {
    step: "03",
    name: "Stem & speaker separation",
    engine: "Demucs htdemucs_ft",
    detail:
      "Separates dialogue from music beds and exports per-speaker gated stems from diarization turns.",
  },
  {
    step: "04",
    name: "Mixed-language transcription",
    engine: "WhisperX + Arabic dialect + Nemotron-3",
    detail:
      "Produces word-level aligned transcripts across English and 6 Arabic dialects (plus Auto), merged by script and confidence with speaker attribution.",
  },
  {
    step: "05",
    name: "Rough-cut preparation",
    engine: "ROUGH-CUT.md + SRT / VTT",
    detail:
      "Detects false starts and same-speaker retakes, filters off-camera feeders by role, and exports frame-accurate timecodes plus before/after cut transcripts.",
  },
];

const DELIVERABLES = [
  {
    artifact: "enhanced.mp3 / .wav",
    spec: "192 kbps MP3 or 48 kHz WAV",
    description: "Restored, dereverbed, noise-reduced, and studio-finished dialogue master.",
  },
  {
    artifact: "dialogue / music",
    spec: "Separated stems",
    description: "Isolated speech and music tracks for independent NLE mixing.",
  },
  {
    artifact: "speaker_*.mp3 / .wav",
    spec: "Gated stems",
    description: "Per-speaker tracks derived from diarization speaker turns.",
  },
  {
    artifact: "ROUGH-CUT.md",
    spec: "Frame-accurate table",
    description:
      "Structured detailed transcription with SMPTE timecodes, frame ranges, and speaker attribution.",
  },
  {
    artifact: "captions.srt / raw.vtt",
    spec: "Word-chunked captions",
    description:
      "Track-scoped inline caption editing with corrected SRT export directly from the viewer.",
  },
];

const FLOW_PATHS: {
  id: Exclude<FlowBranch, "all">;
  label: string;
  caption: string;
  inPath: string;
  outPath: string;
  midY: number;
  stageNum: string;
  stageTitle: string;
  stageSub: string;
  outTitle: string;
  outSub: string;
}[] = [
  {
    id: "restore",
    label: "Restore",
    caption:
      "DeepFilterNet3, UVR De-Reverb, and Sidon 48 kHz restore studio clarity with warm condenser voicing.",
    inPath: "M 190 170 C 275 170, 295 76, 380 76",
    outPath: "M 560 76 C 645 76, 665 76, 750 76",
    midY: 76,
    stageNum: "01",
    stageTitle: "Denoise & Enhance",
    stageSub: "DeepFilterNet3 · Sidon 48 kHz",
    outTitle: "enhanced.wav",
    outSub: "48 kHz studio master",
  },
  {
    id: "separate",
    label: "Separate",
    caption:
      "Demucs htdemucs_ft isolates dialogue from music and exports gated per-speaker stems.",
    inPath: "M 190 170 L 380 170",
    outPath: "M 560 170 L 750 170",
    midY: 170,
    stageNum: "02",
    stageTitle: "Stem Separation",
    stageSub: "Demucs · Speaker gates",
    outTitle: "dialogue & music",
    outSub: "Isolated multi-track stems",
  },
  {
    id: "cut",
    label: "Transcribe & Cut",
    caption:
      "WhisperX and Nemotron-3 align English/Arabic speech and generate a frame-accurate ROUGH-CUT.md.",
    inPath: "M 190 170 C 275 170, 295 264, 380 264",
    outPath: "M 560 264 C 645 264, 665 264, 750 264",
    midY: 264,
    stageNum: "03",
    stageTitle: "Transcribe & Cut",
    stageSub: "WhisperX · Nemotron-3",
    outTitle: "ROUGH-CUT.md",
    outSub: "Keep / Remove + SRT",
  },
];

function SignalFlowMap() {
  const [activeBranch, setActiveBranch] = useState<FlowBranch>("all");

  const activeCaption =
    activeBranch === "all"
      ? "One source recording branches into parallel non-destructive stages and outputs NLE-ready deliverables."
      : FLOW_PATHS.find((p) => p.id === activeBranch)?.caption;

  return (
    <div
      aria-label="Signal flow map"
      className="mx-auto max-w-6xl overflow-hidden rounded-3xl border border-outline-variant bg-surface-container-lowest"
    >
      <div className="relative px-4 pb-2 pt-6 sm:px-8 sm:pt-8">
        <svg
          viewBox="0 0 940 340"
          className="h-auto w-full select-none text-on-surface"
          role="img"
          aria-label="Parecut signal flow from raw shoot audio through restoration, separation, and transcription to NLE deliverables"
        >
          {/* Subtle architectural blueprint rails */}
          <g stroke="currentColor" strokeOpacity={0.06} strokeWidth={1}>
            <line x1={105} y1={24} x2={105} y2={316} strokeDasharray="3 5" />
            <line x1={470} y1={24} x2={470} y2={316} strokeDasharray="3 5" />
            <line x1={835} y1={24} x2={835} y2={316} strokeDasharray="3 5" />
            <line x1={40} y1={170} x2={900} y2={170} strokeOpacity={0.03} />
          </g>

          {/* Column Labels */}
          <g
            fill="currentColor"
            fillOpacity={0.42}
            fontFamily="var(--font-mono)"
            fontSize={10}
          >
            <text x={105} y={22} textAnchor="middle">
              INPUT
            </text>
            <text x={470} y={22} textAnchor="middle">
              MODULAR PIPELINE
            </text>
            <text x={835} y={22} textAnchor="middle">
              NLE DELIVERABLES
            </text>
          </g>

          {/* Flow Curves & Animated Pulses */}
          {FLOW_PATHS.map((branch, idx) => {
            const isHighlighted =
              activeBranch === "all" || activeBranch === branch.id;
            const baseOpacity = isHighlighted ? 0.25 : 0.08;
            const pulseOpacity = isHighlighted ? 0.95 : 0.12;

            return (
              <g key={branch.id}>
                {/* Base static tracks */}
                <path
                  d={branch.inPath}
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity={baseOpacity}
                  strokeWidth={1.5}
                />
                <path
                  d={branch.outPath}
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity={baseOpacity}
                  strokeWidth={1.5}
                />

                {/* Animated signal pulses */}
                <path
                  d={branch.inPath}
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity={pulseOpacity}
                  strokeWidth={2}
                  strokeLinecap="round"
                  className={
                    idx % 2 === 1
                      ? "animate-signal-flow-delayed"
                      : "animate-signal-flow"
                  }
                />
                <path
                  d={branch.outPath}
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity={pulseOpacity}
                  strokeWidth={2}
                  strokeLinecap="round"
                  className={
                    idx % 2 === 0
                      ? "animate-signal-flow-delayed"
                      : "animate-signal-flow"
                  }
                />
              </g>
            );
          })}

          {/* Left Input Node: Raw Shoot Audio (Isometric stacked card) */}
          <g transform="translate(20, 126)">
            <rect
              x={6}
              y={6}
              width={170}
              height={88}
              rx={12}
              fill="#0a0a0a"
              stroke="currentColor"
              strokeOpacity={0.14}
            />
            <rect
              x={0}
              y={0}
              width={170}
              height={88}
              rx={12}
              fill="#141414"
              stroke="currentColor"
              strokeOpacity={0.35}
            />
            <text
              x={18}
              y={26}
              fill="currentColor"
              fillOpacity={0.5}
              fontFamily="var(--font-mono)"
              fontSize={10}
            >
              00 · SOURCE
            </text>
            <text
              x={18}
              y={46}
              fill="currentColor"
              fontSize={13}
              fontWeight={600}
            >
              Raw shoot audio
            </text>
            {/* Mini abstract waveform glyph */}
            <path
              d="M 18 66 Q 26 56, 34 66 T 50 66 T 66 62 T 82 66 T 98 58 T 114 66 T 130 66 T 148 66"
              fill="none"
              stroke="currentColor"
              strokeOpacity={0.65}
              strokeWidth={1.5}
              strokeLinecap="round"
            />
            <circle cx={170} cy={44} r={3.5} fill="currentColor" />
          </g>

          {/* Center Pipeline Nodes & Right Output Nodes */}
          {FLOW_PATHS.map((branch) => {
            const isHighlighted =
              activeBranch === "all" || activeBranch === branch.id;
            const nodeOpacity = isHighlighted ? 1 : 0.35;
            const yTop = branch.midY - 34;

            return (
              <g
                key={branch.id}
                style={{ opacity: nodeOpacity }}
                className="cursor-pointer transition-opacity duration-200"
                onClick={() =>
                  setActiveBranch((cur) =>
                    cur === branch.id ? "all" : branch.id,
                  )
                }
              >
                {/* Center Stage Node */}
                <g transform={`translate(380, ${yTop})`}>
                  <rect
                    x={4}
                    y={4}
                    width={180}
                    height={68}
                    rx={12}
                    fill="#0a0a0a"
                    stroke="currentColor"
                    strokeOpacity={0.12}
                  />
                  <rect
                    x={0}
                    y={0}
                    width={180}
                    height={68}
                    rx={12}
                    fill="#151515"
                    stroke="currentColor"
                    strokeOpacity={isHighlighted ? 0.45 : 0.2}
                  />
                  <circle cx={0} cy={34} r={3} fill="currentColor" />
                  <circle cx={180} cy={34} r={3} fill="currentColor" />
                  <text
                    x={16}
                    y={24}
                    fill="currentColor"
                    fillOpacity={0.5}
                    fontFamily="var(--font-mono)"
                    fontSize={10}
                  >
                    STAGE {branch.stageNum}
                  </text>
                  <text
                    x={16}
                    y={42}
                    fill="currentColor"
                    fontSize={13}
                    fontWeight={600}
                  >
                    {branch.stageTitle}
                  </text>
                  <text
                    x={16}
                    y={57}
                    fill="currentColor"
                    fillOpacity={0.55}
                    fontFamily="var(--font-mono)"
                    fontSize={10}
                  >
                    {branch.stageSub}
                  </text>
                </g>

                {/* Right Output Deliverable Node */}
                <g transform={`translate(750, ${yTop})`}>
                  <rect
                    x={0}
                    y={0}
                    width={170}
                    height={68}
                    rx={12}
                    fill="#101010"
                    stroke="currentColor"
                    strokeOpacity={isHighlighted ? 0.38 : 0.18}
                  />
                  <circle cx={0} cy={34} r={3} fill="currentColor" />
                  <text
                    x={16}
                    y={28}
                    fill="currentColor"
                    fontFamily="var(--font-mono)"
                    fontSize={12}
                    fontWeight={500}
                  >
                    {branch.outTitle}
                  </text>
                  <text
                    x={16}
                    y={48}
                    fill="currentColor"
                    fillOpacity={0.55}
                    fontSize={11}
                  >
                    {branch.outSub}
                  </text>
                </g>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Bottom Interactive Branch Selector + Caption */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-outline-variant bg-surface-container-low px-5 py-3.5">
        <div
          role="group"
          aria-label="Filter signal flow"
          className="flex flex-wrap items-center gap-1.5"
        >
          {(
            [
              ["all", "All flows"],
              ["restore", "01 Restore"],
              ["separate", "02 Separate"],
              ["cut", "03 Transcribe & Cut"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={activeBranch === id}
              onClick={() => setActiveBranch(id)}
              className={`rounded-full px-3 py-1 text-[12px] font-medium transition-colors duration-150 ease-standard ${
                activeBranch === id
                  ? "bg-primary text-on-primary"
                  : "border border-outline-variant text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <p className="text-[12px] text-on-surface-variant">{activeCaption}</p>
      </div>
    </div>
  );
}

const STACK_ITEMS: Array<{ label: string; mono?: boolean }> = [
  { label: "WAV · MP4 · MOV", mono: true },
  { label: "DeepFilterNet3" },
  { label: "UVR De-Reverb" },
  { label: "Sidon 48 kHz" },
  { label: "Demucs" },
  { label: "WhisperX" },
  { label: "Nemotron-3" },
  { label: "SRT · VTT", mono: true },
  { label: "DaVinci Resolve" },
  { label: "Premiere Pro" },
  { label: "ROUGH-CUT.md", mono: true },
];

const LANDING_PACKS = [
  { price: "$2", credits: "400", bonus: null },
  { price: "$5", credits: "1,000", bonus: null },
  { price: "$10", credits: "2,100", bonus: "+5%" },
  { price: "$25", credits: "5,500", bonus: "+10%" },
  { price: "$50", credits: "11,500", bonus: "+15%" },
  { price: "$100", credits: "24,000", bonus: "+20%" },
];

const LANDING_RATES = [
  { name: "Noise reduction", value: "1", suffix: "/ min" },
  { name: "Music separation", value: "2", suffix: "/ min" },
  { name: "Speaker separation", value: "2", suffix: "/ min" },
  { name: "Transcribe & rough cut", value: "2–3", suffix: "/ min" },
  { name: "Enhance (De-Reverb + Studio)", value: "3–4", suffix: "/ min" },
];

function buildPreviewPeaks(mode: "dialogue" | "music" | "gated"): number[] {
  const count = 160;
  const peaks: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = i / (count - 1);
    const fine =
      Math.abs(Math.sin(i * 0.73) * Math.cos(i * 0.31)) * 0.65 +
      Math.abs(Math.sin(i * 1.91)) * 0.35;
    if (mode === "music") {
      const swell = 0.36 + 0.14 * Math.sin(t * Math.PI * 5);
      peaks.push(Math.min(1, swell * (0.65 + 0.35 * fine)));
    } else if (mode === "gated") {
      const inTurn =
        (t > 0.06 && t < 0.28) ||
        (t > 0.44 && t < 0.63) ||
        (t > 0.76 && t < 0.91);
      if (!inTurn) {
        peaks.push(0.015);
      } else {
        const phrase = 0.4 + 0.6 * Math.abs(Math.sin(i * 0.41));
        peaks.push(Math.min(1, phrase * (0.45 + 0.55 * fine)));
      }
    } else {
      const phrase = 0.28 + 0.72 * Math.abs(Math.sin(t * Math.PI * 7.5 + 0.4));
      peaks.push(Math.min(1, phrase * (0.4 + 0.6 * fine)));
    }
  }
  return peaks;
}

const PREVIEW_LANES: {
  label: string;
  tag: string;
  wave: string;
  peaks: number[];
}[] = [
  {
    label: "Enhanced dialogue",
    tag: "-16 LUFS",
    wave: "#EDEDED",
    peaks: buildPreviewPeaks("dialogue"),
  },
  {
    label: "Music stem",
    tag: "Demucs",
    wave: "#9A9A9A",
    peaks: buildPreviewPeaks("music"),
  },
  {
    label: "Speaker 00 (gated)",
    tag: "Nemotron-3",
    wave: "#B5B5B5",
    peaks: buildPreviewPeaks("gated"),
  },
];

function PreviewWaveform({ peaks, color }: { peaks: number[]; color: string }) {
  const max = Math.max(1e-6, ...peaks);
  const count = peaks.length;
  let upper = "";
  let lower = "";

  for (let index = 0; index < count; index += 1) {
    const x = (index / (count - 1)) * 1000;
    const normalized = Math.pow(Math.min(1, peaks[index] / max), 0.72);
    const y = Math.max(0.7, normalized * 46);
    upper += `${index === 0 ? "M" : "L"}${x.toFixed(1)},${(50 - y).toFixed(1)} `;
  }
  for (let index = count - 1; index >= 0; index -= 1) {
    const x = (index / (count - 1)) * 1000;
    const normalized = Math.pow(Math.min(1, peaks[index] / max), 0.72);
    const y = Math.max(0.7, normalized * 46);
    lower += `L${x.toFixed(1)},${(50 + y).toFixed(1)} `;
  }

  return (
    <svg
      viewBox="0 0 1000 100"
      preserveAspectRatio="none"
      aria-hidden="true"
      className="h-8 w-full"
      style={{ color }}
    >
      <path d={`${upper}${lower}Z`} fill="currentColor" />
    </svg>
  );
}

export default function Landing() {
  const { me } = useAuth();

  return (
    <div className="min-h-screen overflow-x-clip bg-surface text-on-surface antialiased">
      <header className="sticky top-0 z-30 border-b border-outline-variant/60 bg-surface/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-6">
          <Link to="/" className="shrink-0">
            <img
              src="/brand/login-logo.png"
              alt="Parecut"
              width={572}
              height={600}
              decoding="async"
              fetchPriority="high"
              className="h-9 w-auto"
            />
          </Link>

          <nav
            aria-label="Landing navigation"
            className="hidden items-center gap-1 text-[14px] text-on-surface-variant md:flex"
          >
            <a
              href="#launch-film"
              className="rounded-full px-4 py-2 transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
            >
              Film
            </a>
            <a
              href="#capabilities"
              className="rounded-full px-4 py-2 transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
            >
              Capabilities
            </a>
            <a
              href="#architecture"
              className="rounded-full px-4 py-2 transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
            >
              Architecture
            </a>
            <a
              href="#pipeline"
              className="rounded-full px-4 py-2 transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
            >
              Pipeline
            </a>
            <a
              href="#pricing"
              className="rounded-full px-4 py-2 transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
            >
              Pricing
            </a>
          </nav>

          <div className="flex items-center gap-2">
            {me ? (
              <Link
                to="/"
                className="inline-flex h-10 items-center gap-2 rounded-full bg-primary px-5 text-[14px] font-medium text-on-primary transition-colors duration-150 ease-standard hover:bg-[#dcdcdc] active:bg-[#c9c9c9]"
              >
                Open dashboard
                <Icon name="arrow_forward" size={16} />
              </Link>
            ) : (
              <>
                <Link
                  to="/login"
                  className="inline-flex h-10 items-center rounded-full px-4 text-[14px] font-medium text-on-surface-variant transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
                >
                  Sign in
                </Link>
                <Link
                  to="/register"
                  className="inline-flex h-10 items-center rounded-full bg-primary px-5 text-[14px] font-medium text-on-primary transition-colors duration-150 ease-standard hover:bg-[#dcdcdc] active:bg-[#c9c9c9]"
                >
                  Get started
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main>
        <section className="px-6 pt-16 pb-20 sm:pt-24 sm:pb-28">
          <div className="mx-auto max-w-4xl text-center">
            <h1 className="text-[48px] font-semibold leading-[1.03] tracking-[-0.035em] sm:text-[68px] lg:text-[76px]">
              Raw audio in.
              <br />
              <span className="font-light italic text-on-surface-variant">
                A clean cut out.
              </span>
            </h1>
            <p className="mx-auto mt-6 max-w-[54ch] text-[17px] leading-[1.6] text-on-surface-variant sm:text-[19px]">
              Studio-grade voice restoration, isolated stems, and waveform-snapped
              word-level{" "}
              <span className="font-mono text-[15px] text-on-surface">
                ROUGH-CUT.md
              </span>{" "}
              — engineered for DaVinci Resolve and Premiere Pro.
            </p>

            <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
              {me ? (
                <Link
                  to="/new"
                  className="inline-flex h-12 items-center gap-2 rounded-full bg-primary px-7 text-[15px] font-medium text-on-primary transition-colors duration-150 ease-standard hover:bg-[#dcdcdc] active:bg-[#c9c9c9]"
                >
                  New project
                  <Icon name="arrow_forward" size={18} />
                </Link>
              ) : (
                <Link
                  to="/register"
                  className="inline-flex h-12 items-center gap-2 rounded-full bg-primary px-7 text-[15px] font-medium text-on-primary transition-colors duration-150 ease-standard hover:bg-[#dcdcdc] active:bg-[#c9c9c9]"
                >
                  Start free
                  <span className="animate-arrow-nudge inline-flex">
                    <Icon name="arrow_forward" size={18} />
                  </span>
                </Link>
              )}
              <a
                href="#architecture"
                className="inline-flex h-12 items-center rounded-full border border-outline px-6 text-[15px] font-medium text-on-surface transition-colors duration-150 ease-standard hover:bg-surface-container-high"
              >
                Inspect pipeline
              </a>
            </div>
          </div>

          <div className="mx-auto mt-14 w-full max-w-6xl sm:mt-16">
            <LaunchFilm />
          </div>

          <div className="mx-auto mt-14 w-full max-w-5xl text-center">
            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-on-surface-variant/80">
              Built for your post stack
            </p>
            <div className="mt-4 overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_12%,black_88%,transparent)]">
              <div className="animate-stack-marquee flex w-max items-center text-[13px] font-medium text-on-surface-variant">
                <div className="flex shrink-0 items-center gap-8 pr-8 whitespace-nowrap">
                  {STACK_ITEMS.map((item) => (
                    <span
                      key={item.label}
                      className={item.mono ? "font-mono text-[12px]" : undefined}
                    >
                      {item.label}
                    </span>
                  ))}
                </div>
                <div
                  aria-hidden="true"
                  className="flex shrink-0 items-center gap-8 pr-8 whitespace-nowrap"
                >
                  {STACK_ITEMS.map((item) => (
                    <span
                      key={`dup-${item.label}`}
                      className={item.mono ? "font-mono text-[12px]" : undefined}
                    >
                      {item.label}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        <section
          id="capabilities"
          className="scroll-mt-20 px-6 py-20 sm:py-28"
        >
          <div className="mx-auto max-w-6xl">
            <div className="mx-auto max-w-2xl text-center">
              <p className="font-mono text-[12px] text-on-surface-variant">
                Built for real shoots
              </p>
              <h2 className="mt-3 text-[34px] font-semibold leading-[1.1] tracking-[-0.025em] sm:text-[44px]">
                Everything between raw audio and your NLE timeline.
              </h2>
            </div>

            <div className="mt-14 grid gap-5 lg:grid-cols-12">
              <div className="flex flex-col justify-between rounded-3xl border border-outline-variant bg-surface-container p-8 transition-colors duration-150 ease-standard hover:border-outline/70 sm:p-10 lg:col-span-7">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-mono text-[12px] text-on-surface-variant">
                      01 · Restoration &amp; stems
                    </p>
                    <span className="rounded-full border border-outline-variant px-3 py-1 font-mono text-[11px] text-on-surface-variant">
                      MP3 · 48 kHz WAV
                    </span>
                  </div>
                  <h3 className="mt-5 text-[24px] font-semibold leading-[1.2] tracking-[-0.015em] sm:text-[28px]">
                    Strip room echo and noise, isolate dialogue, keep music separate.
                  </h3>
                  <p className="mt-3 max-w-[54ch] text-[15px] leading-6 text-on-surface-variant">
                    Run DeepFilterNet3, UVR De-Reverb, Sidon 48 kHz with condenser
                    voicing, and Demucs separation as independent non-destructive tracks.
                  </p>
                </div>

                {/* Continuous mirrored waveform preview matching the Timeline editor */}
                <div className="mt-8 space-y-2 rounded-2xl border border-outline-variant bg-surface-container-lowest p-4">
                  {PREVIEW_LANES.map((lane) => (
                    <div
                      key={lane.label}
                      className="flex items-center gap-3 rounded-lg border border-outline-variant/60 bg-surface-container-low px-3 py-2"
                    >
                      <div className="w-32 shrink-0">
                        <p className="truncate text-[12px] font-medium text-on-surface">
                          {lane.label}
                        </p>
                        <p className="font-mono text-[10px] text-on-surface-variant">
                          {lane.tag}
                        </p>
                      </div>
                      <div className="relative flex-1 overflow-hidden">
                        <PreviewWaveform peaks={lane.peaks} color={lane.wave} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex flex-col justify-between rounded-3xl border border-outline-variant bg-surface-container-low p-8 transition-colors duration-150 ease-standard hover:border-outline/70 sm:p-10 lg:col-span-5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-mono text-[12px] text-on-surface-variant">
                      02 · Word-level cut spec
                    </p>
                    <span className="rounded-full border border-outline-variant px-3 py-1 font-mono text-[11px] text-on-surface-variant">
                      ROUGH-CUT.md
                    </span>
                  </div>
                  <h3 className="mt-5 text-[24px] font-semibold leading-[1.2] tracking-[-0.015em] sm:text-[26px]">
                    Every word snapped to the wave and frame.
                  </h3>
                  <p className="mt-3 text-[15px] leading-6 text-on-surface-variant">
                    A 10 ms loudness map snaps word and cut edges onto real speech
                    boundaries with 50 ms pre / 80 ms post padding and exports a
                    structured{" "}
                    <span className="font-mono text-[13px] text-on-surface">
                      ROUGH-CUT.md
                    </span>
                    .
                  </p>
                </div>

                {/* Real word-level markdown table preview */}
                <div className="mt-8 overflow-hidden rounded-2xl border border-outline-variant bg-surface-container-lowest font-mono text-[11px]">
                  <div className="grid grid-cols-[4.8rem_4.8rem_1fr] border-b border-outline-variant bg-surface-container-low px-3.5 py-2 text-on-surface-variant">
                    <span>In (TC)</span>
                    <span>Out (TC)</span>
                    <span className="text-right">Word</span>
                  </div>
                  {[
                    { s: "00:00:13:22", e: "00:00:14:13", w: "أوكي." },
                    { s: "00:00:15:07", e: "00:00:15:13", w: "خلينا" },
                    { s: "00:00:15:13", e: "00:00:16:01", w: "نبدأ" },
                  ].map((row) => (
                    <div
                      key={row.s}
                      className="grid grid-cols-[4.8rem_4.8rem_1fr] border-b border-outline-variant/50 px-3.5 py-2 last:border-b-0"
                    >
                      <span className="text-on-surface-variant">{row.s}</span>
                      <span className="text-on-surface-variant">{row.e}</span>
                      <span className="text-right font-sans text-[13px] text-on-surface">
                        {row.w}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex flex-col justify-between rounded-3xl border border-outline-variant bg-surface-container-low p-8 transition-colors duration-150 ease-standard hover:border-outline/70 sm:p-10 lg:col-span-5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-mono text-[12px] text-on-surface-variant">
                      03 · Dialectal Arabic &amp; English
                    </p>
                    <span className="rounded-full border border-outline-variant px-3 py-1 font-mono text-[11px] text-on-surface-variant">
                      EN · 6 AR dialects
                    </span>
                  </div>
                  <h3 className="mt-5 text-[24px] font-semibold leading-[1.2] tracking-[-0.015em] sm:text-[26px]">
                    Colloquial Arabic that stays colloquial.
                  </h3>
                  <p className="mt-3 text-[15px] leading-6 text-on-surface-variant">
                    Dedicated dialectal Arabic ASR with dialect-tuned prompts plus
                    WhisperX English and Nemotron-3 speaker diarization.
                  </p>
                </div>

                <div className="mt-8 flex flex-wrap gap-2 font-mono text-[11px]">
                  {[
                    "Egyptian · مصري",
                    "Gulf · خليجي",
                    "Levantine · شامي",
                    "Maghrebi · مغاربي",
                    "Iraqi · عراقي",
                    "MSA · فصحى",
                    "English",
                  ].map((tag, i) => (
                    <span
                      key={tag}
                      className={`rounded-full border px-3 py-1.5 ${
                        i === 0
                          ? "border-primary bg-primary font-medium text-on-primary"
                          : "border-outline-variant bg-surface-container-lowest text-on-surface-variant"
                      }`}
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              </div>

              <div className="flex flex-col justify-between rounded-3xl border border-outline-variant bg-surface-container p-8 transition-colors duration-150 ease-standard hover:border-outline/70 sm:p-10 lg:col-span-7">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-mono text-[12px] text-on-surface-variant">
                      04 · Non-destructive timeline
                    </p>
                    <span className="inline-flex items-center gap-1 rounded-full border border-outline-variant px-3 py-1 font-mono text-[11px] text-on-surface-variant">
                      <CreditAmount value={0} suffix="draft" size={12} />
                    </span>
                  </div>
                  <h3 className="mt-5 text-[24px] font-semibold leading-[1.2] tracking-[-0.015em] sm:text-[28px]">
                    Audition every layer in sync before exporting.
                  </h3>
                  <p className="mt-3 max-w-[54ch] text-[15px] leading-6 text-on-surface-variant">
                    Projects open as free drafts. Solo and compare stems in the Web
                    Audio timeline, edit captions inline, switch speaker roles, and
                    export SRT or{" "}
                    <span className="font-mono text-[13px] text-on-surface">
                      ROUGH-CUT.md
                    </span>{" "}
                    straight to your suite.
                  </p>
                </div>

                <div className="mt-8 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-outline-variant bg-surface-container-lowest px-4 py-3.5">
                  <div className="flex items-center gap-3">
                    <span className="grid size-9 place-items-center rounded-full bg-primary text-on-primary">
                      <Icon name="play_arrow" size={18} />
                    </span>
                    <span className="font-mono text-[12px] text-on-surface">
                      01:14 / 89:18
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                    <span className="rounded-full bg-primary px-3 py-1 font-medium text-on-primary">
                      Auto-solo
                    </span>
                    <span className="rounded-full border border-outline-variant px-3 py-1 text-on-surface-variant">
                      Captions · SRT
                    </span>
                    <span className="rounded-full border border-outline-variant px-3 py-1 text-on-surface-variant">
                      ROUGH-CUT.md
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section
          id="architecture"
          className="scroll-mt-20 px-6 py-20 sm:py-28"
        >
          <div className="mx-auto max-w-6xl">
            <div className="mb-10 flex flex-wrap items-end justify-between gap-4">
              <div className="max-w-2xl">
                <p className="font-mono text-[12px] text-on-surface-variant">
                  Signal architecture
                </p>
                <h2 className="mt-3 text-[34px] font-semibold leading-[1.1] tracking-[-0.025em] sm:text-[42px]">
                  One recording, parallel non-destructive outputs.
                </h2>
              </div>
              <p className="font-mono text-[12px] text-on-surface-variant">
                Click any branch to isolate
              </p>
            </div>
            <SignalFlowMap />
          </div>
        </section>

        <section
          id="pipeline"
          className="scroll-mt-20 border-b border-outline-variant px-6 py-20"
        >
          <div className="mx-auto grid max-w-6xl gap-10 lg:grid-cols-[0.82fr_1.18fr]">
            <div className="lg:sticky lg:top-24 lg:self-start">
              <p className="font-mono text-[12px] text-on-surface-variant">
                01–05 · Modular stages
              </p>
              <h2 className="mt-3 text-[32px] font-semibold leading-10 tracking-[-0.02em]">
                One recording.
                <br />
                Five modular stages.
              </h2>
              <p className="mt-4 max-w-[46ch] text-[15px] leading-6 text-on-surface-variant">
                Every effect runs on demand as an isolated child job. The
                original recording stays untouched on the timeline while new
                stems and transcripts layer cleanly underneath.
              </p>
            </div>

            <ol className="divide-y divide-outline-variant overflow-hidden rounded-2xl border border-outline-variant bg-surface-container">
              {PIPELINE_STAGES.map((stage) => (
                <li
                  key={stage.step}
                  className="grid gap-3 px-6 py-5 sm:grid-cols-[2.5rem_1fr]"
                >
                  <span className="font-mono text-[13px] text-on-surface-variant">
                    {stage.step}
                  </span>
                  <div>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h3 className="text-[16px] font-medium text-on-surface">
                        {stage.name}
                      </h3>
                      <span className="font-mono text-[12px] text-on-surface-variant">
                        {stage.engine}
                      </span>
                    </div>
                    <p className="mt-2 max-w-[58ch] text-[14px] leading-6 text-on-surface-variant">
                      {stage.detail}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section
          id="deliverables"
          className="scroll-mt-20 border-b border-outline-variant px-6 py-20"
        >
          <div className="mx-auto grid max-w-6xl gap-8 lg:grid-cols-[1.15fr_0.85fr]">
            <div>
              <h2 className="text-[22px] font-medium leading-7 tracking-[-0.01em]">
                Deliverables built for the NLE
              </h2>
              <p className="mt-2 max-w-[54ch] text-[15px] leading-6 text-on-surface-variant">
                Download clean audio stems, frame-accurate cut specifications,
                and edited caption files straight from the project inspector.
              </p>

              <div className="mt-6 overflow-hidden rounded-2xl border border-outline-variant bg-surface-container">
                <div className="divide-y divide-outline-variant">
                  {DELIVERABLES.map((item) => (
                    <div
                      key={item.artifact}
                      className="grid gap-2 px-5 py-4 sm:grid-cols-[13rem_1fr] sm:items-baseline"
                    >
                      <div>
                        <p className="font-mono text-[13px] font-medium text-on-surface">
                          {item.artifact}
                        </p>
                        <p className="mt-0.5 font-mono text-[11px] text-on-surface-variant">
                          {item.spec}
                        </p>
                      </div>
                      <p className="text-[14px] leading-5 text-on-surface-variant">
                        {item.description}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div
              id="workflow"
              className="flex flex-col justify-between rounded-2xl border border-outline-variant bg-surface-container-low p-6"
            >
              <div>
                <h2 className="text-[22px] font-medium leading-7 tracking-[-0.01em]">
                  Non-destructive by design
                </h2>
                <p className="mt-2 text-[14px] leading-6 text-on-surface-variant">
                  Projects open as zero-cost drafts. You only spend processing
                  credits on the effects you run.
                </p>

                <ol className="mt-6 space-y-4">
                  <li className="border-t border-outline-variant pt-4">
                    <p className="inline-flex items-center gap-1.5 font-mono text-[12px] text-on-surface-variant">
                      <span>Step 01 ·</span>
                      <CreditAmount value={0} size={12} />
                    </p>
                    <p className="mt-1 text-[15px] font-medium text-on-surface">
                      Upload source media as a draft
                    </p>
                    <p className="mt-1 text-[13px] leading-5 text-on-surface-variant">
                      Set your timeline frame rate and open the multi-track
                      editor immediately.
                    </p>
                  </li>
                  <li className="border-t border-outline-variant pt-4">
                    <p className="font-mono text-[12px] text-on-surface-variant">
                      Step 02 · Pay per effect
                    </p>
                    <p className="mt-1 text-[15px] font-medium text-on-surface">
                      Audition stems and apply effects on demand
                    </p>
                    <p className="mt-1 text-[13px] leading-5 text-on-surface-variant">
                      Mute and unmute tracks in sync, tune studio polish
                      parameters, and switch speaker roles without re-running ASR.
                    </p>
                  </li>
                  <li className="border-t border-outline-variant pt-4">
                    <p className="font-mono text-[12px] text-on-surface-variant">
                      Step 03 · Automatic refunds
                    </p>
                    <p className="mt-1 text-[15px] font-medium text-on-surface">
                      Export stems, SRT captions, and ROUGH-CUT.md
                    </p>
                    <p className="mt-1 text-[13px] leading-5 text-on-surface-variant">
                      Credits reserve when a run starts and refund automatically
                      if any stage fails.
                    </p>
                  </li>
                </ol>
              </div>
            </div>
          </div>
        </section>

        <section
          id="pricing"
          className="scroll-mt-20 border-b border-outline-variant px-6 py-20"
        >
          <div className="mx-auto max-w-6xl">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="max-w-xl">
                <p className="font-mono text-[12px] text-on-surface-variant">
                  Pay-as-you-go credits
                </p>
                <h2 className="mt-3 text-[32px] font-semibold leading-10 tracking-[-0.02em]">
                  Top up what you use. Credits never expire.
                </h2>
              </div>
              <p className="font-mono text-[12px] text-on-surface-variant">
                100 free credits on signup · No subscription
              </p>
            </div>

            <div className="mt-10 grid gap-6 lg:grid-cols-[1.2fr_0.8fr]">
              <div className="rounded-2xl border border-outline-variant bg-surface-container p-6">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="text-[16px] font-medium text-on-surface">
                    One-time top-up packs
                  </h3>
                  <span className="font-mono text-[12px] text-on-surface-variant">
                    200 credits per $1 base
                  </span>
                </div>

                <div className="mt-5 grid gap-3 sm:grid-cols-3">
                  {LANDING_PACKS.map((pack) => (
                    <div
                      key={pack.price}
                      className="rounded-xl border border-outline-variant bg-surface-container-low p-4 transition-colors duration-150 ease-standard hover:border-outline"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xl font-semibold text-on-surface">
                          {pack.price}
                        </span>
                        {pack.bonus ? (
                          <span className="rounded-lg bg-primary px-2 py-0.5 font-mono text-[10px] font-medium text-on-primary">
                            {pack.bonus}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-2 font-mono text-[13px] text-on-surface-variant">
                        <CreditAmount value={pack.credits} size={13} />
                      </p>
                    </div>
                  ))}
                </div>

                <p className="mt-5 text-[13px] leading-5 text-on-surface-variant">
                  Every effect displays its exact credit cost before running, and
                  failed jobs are refunded automatically.
                </p>
              </div>

              <div className="flex flex-col justify-between rounded-2xl border border-outline-variant bg-surface-container-low p-6">
                <div>
                  <h3 className="text-[16px] font-medium text-on-surface">
                    Compute-weighted rates
                  </h3>
                  <p className="mt-1 text-[13px] text-on-surface-variant">
                    Per audio minute, rounded up to whole minutes.
                  </p>
                  <dl className="mt-4 divide-y divide-outline-variant">
                    {LANDING_RATES.map((item) => (
                      <div
                        key={item.name}
                        className="flex items-baseline justify-between gap-3 py-2.5 text-[13px]"
                      >
                        <dt className="text-on-surface">{item.name}</dt>
                        <dd className="shrink-0 font-mono text-on-surface-variant">
                          <CreditAmount
                            value={item.value}
                            suffix={item.suffix}
                            size={13}
                          />
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>

                <div className="mt-5 rounded-xl border border-outline-variant bg-surface-container p-4">
                  <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-on-surface-variant">
                    Example · 10-minute video
                  </p>
                  <p className="mt-1.5 text-[13px] text-on-surface">
                    Enhance w/ De-Reverb + Transcribe ={" "}
                    <CreditAmount
                      value={60}
                      suffix="($0.30)"
                      size={13}
                      className="font-medium text-on-surface"
                    />
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="px-6 py-20 sm:py-28">
          <div className="mx-auto max-w-6xl rounded-3xl border border-outline-variant bg-surface-container px-8 py-16 text-center sm:px-14 sm:py-24">
            <h2 className="text-[36px] font-semibold leading-[1.08] tracking-[-0.025em] sm:text-[52px]">
              Ready for the dark suite.
            </h2>
            <p className="mx-auto mt-4 max-w-[46ch] text-[16px] leading-7 text-on-surface-variant">
              Start with 100 free credits and run your own shoot audio through
              the pipeline. No card required.
            </p>
            <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
              {me ? (
                <Link
                  to="/"
                  className="inline-flex h-12 items-center rounded-full bg-primary px-7 text-[15px] font-medium text-on-primary transition-colors duration-150 ease-standard hover:bg-[#dcdcdc] active:bg-[#c9c9c9]"
                >
                  Open dashboard
                </Link>
              ) : (
                <>
                  <Link
                    to="/register"
                    className="inline-flex h-12 items-center rounded-full bg-primary px-7 text-[15px] font-medium text-on-primary transition-colors duration-150 ease-standard hover:bg-[#dcdcdc] active:bg-[#c9c9c9]"
                  >
                    Create free account
                  </Link>
                  <Link
                    to="/login"
                    className="inline-flex h-12 items-center rounded-full border border-outline px-6 text-[15px] font-medium text-on-surface transition-colors duration-150 ease-standard hover:bg-surface-container-high"
                  >
                    Sign in
                  </Link>
                </>
              )}
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-outline-variant/60 bg-surface">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-8 text-[13px] text-on-surface-variant">
          <div className="flex flex-wrap items-center gap-4">
            <span className="font-mono text-[12px] tracking-[0.22em] text-on-surface">
              PARECUT
            </span>
            <span>AI audio engineering and rough-cut preparation</span>
            <a
              href="mailto:hello@parecut.com"
              className="transition-colors duration-150 ease-standard hover:text-on-surface"
            >
              hello@parecut.com
            </a>
          </div>
          <div className="flex flex-wrap items-center gap-5">
            <Link
              to="/terms"
              className="transition-colors duration-150 ease-standard hover:text-on-surface"
            >
              Terms
            </Link>
            <Link
              to="/privacy"
              className="transition-colors duration-150 ease-standard hover:text-on-surface"
            >
              Privacy
            </Link>
            <Link
              to="/refund"
              className="transition-colors duration-150 ease-standard hover:text-on-surface"
            >
              Refund Policy
            </Link>
            <span aria-hidden="true" className="text-outline">
              ·
            </span>
            {me ? (
              <>
                <Link
                  to="/"
                  className="transition-colors duration-150 ease-standard hover:text-on-surface"
                >
                  Dashboard
                </Link>
                <Link
                  to="/new"
                  className="transition-colors duration-150 ease-standard hover:text-on-surface"
                >
                  New project
                </Link>
              </>
            ) : (
              <>
                <Link
                  to="/login"
                  className="transition-colors duration-150 ease-standard hover:text-on-surface"
                >
                  Sign in
                </Link>
                <Link
                  to="/register"
                  className="transition-colors duration-150 ease-standard hover:text-on-surface"
                >
                  Create account
                </Link>
              </>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
