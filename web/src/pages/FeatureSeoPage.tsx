import { Link } from "react-router-dom";
import { useAuth } from "../auth/useAuth";
import CreditAmount from "../components/CreditAmount";
import Icon from "../components/Icon";
import { prefetchMcpDocs } from "../lib/routePreload";
import { usePageSeo } from "../lib/seo";

export type SeoFeatureSlug =
  | "podcast-audio-enhancer"
  | "noise-reduction"
  | "audio-enhancement"
  | "arabic-transcription";

interface FeaturePageConfig {
  slug: SeoFeatureSlug;
  navLabel: string;
  seoTitle: string;
  seoDescription: string;
  eyebrow: string;
  h1: string;
  lead: string;
  rateLabel: string;
  rateValue: string;
  rateSuffix: string;
  steps: Array<{ num: string; title: string; engine: string; detail: string }>;
  highlights: Array<{ title: string; body: string }>;
  faqs: Array<{ q: string; a: string }>;
}

const FEATURE_PAGES: Record<SeoFeatureSlug, FeaturePageConfig> = {
  "podcast-audio-enhancer": {
    slug: "podcast-audio-enhancer",
    navLabel: "Podcast",
    seoTitle: "AI Podcast Audio Enhancer & Studio Noise Reduction | Parecut",
    seoDescription:
      "Turn raw podcast recordings into warm, studio-condenser 48 kHz audio. Remove background noise and room echo, separate speakers, blend stems in real time, and export rough cuts from $0.03/min.",
    eyebrow: "Podcast Audio Enhancer · 48 kHz Studio Chain",
    h1: "Make any podcast sound like a treated studio.",
    lead: "Strip background noise and room echo, restore full-band 48 kHz vocal warmth with condenser-mic voicing, separate hosts and guests into clean stems, and export frame-accurate rough cuts — pay as you go with zero subscription.",
    rateLabel: "Full enhance + transcribe (10-min episode)",
    rateValue: "60",
    rateSuffix: "($0.30)",
    steps: [
      {
        num: "01",
        title: "Noise suppression & room De-Reverb",
        engine: "DeepFilterNet3 + UVR De-Reverb",
        detail:
          "Removes air-conditioner hum, laptop fans, mic bumps, and hollow room reflections without dulling voice transients.",
      },
      {
        num: "02",
        title: "48 kHz vocal restoration & condenser voicing",
        engine: "Sidon v0.1 + Two-pass loudnorm (-16 LUFS)",
        detail:
          "Reconstructs missing high frequencies and adds controlled low-mid warmth normalized to podcast loudness standards.",
      },
      {
        num: "03",
        title: "Real-time Studio FX & stem blending",
        engine: "Browser Web Audio · 0 credits",
        detail:
          "Audition the denoised and enhanced stems in sync, dial per-track EQ, de-esser, gate, and compressor, or marquee-select both stems to merge a custom natural blend.",
      },
      {
        num: "04",
        title: "Speaker tracks, captions & ROUGH-CUT.md",
        engine: "Nemotron-3 + WhisperX + DeepSeek",
        detail:
          "Isolate speakers, mark off-camera prompts as feeders so they drop from the cut, edit SRT captions inline, and export directly for DaVinci Resolve or Premiere Pro.",
      },
    ],
    highlights: [
      {
        title: "No monthly subscription lock-in",
        body: "Start with 100 free credits (no card required). Top up only when you ship episodes — 200 credits per $1, and credits never expire.",
      },
      {
        title: "Lossless 48 kHz WAV or 192 kbps MP3",
        body: "Export clean dialogue masters, isolated music beds, and gated per-speaker stems ready to drop straight onto your NLE timeline.",
      },
      {
        title: "Works in the browser or from your AI agent",
        body: "Use the multi-track web editor or connect parecut-mcp to batch-enhance and transcribe episodes straight from local folders.",
      },
    ],
    faqs: [
      {
        q: "How do I make a podcast recorded in an echoey room sound like a studio?",
        a: "Upload your podcast audio or video as a free draft, then run AI Enhance with De-Reverb enabled. Parecut strips background noise with DeepFilterNet3, removes room reflections with UVR De-Reverb, restores full-band 48 kHz speech with Sidon, and applies condenser voicing normalized to -16 LUFS.",
      },
      {
        q: "Can I blend the enhanced podcast track with the noise-reduced track?",
        a: "Yes. Parecut's non-destructive NLE timeline lets you audition tracks in sync, dial per-track real-time Studio FX (EQ, de-esser, gate, compressor, limiter) at 0 credits, and marquee-select multiple stems to merge a custom blend.",
      },
      {
        q: "Does Parecut separate podcast hosts and guests into individual tracks?",
        a: "Yes. Speaker separation uses Nemotron-3 diarization to identify each speaker turn and export gated per-speaker stems (speaker_00, speaker_01, etc.), and speaker roles let you remove off-camera interviewer prompts from ROUGH-CUT.md.",
      },
    ],
  },
  "noise-reduction": {
    slug: "noise-reduction",
    navLabel: "Noise Reduction",
    seoTitle:
      "AI Noise Reduction Online — Remove Background Noise from Audio & Video | Parecut",
    seoDescription:
      "Remove background noise, HVAC hum, fan hiss, and room tone from audio or video with DeepFilterNet3 while preserving natural voice quality. 1 credit/min, 100 free credits on signup.",
    eyebrow: "AI Noise Reduction · DeepFilterNet3",
    h1: "Remove background noise without touching your voice tone.",
    lead: "Already recorded on a solid microphone? Run standalone DeepFilterNet3 noise reduction to strip HVAC hum, fan hiss, street rumble, and room tone while preserving natural vocal character — 1 credit per minute.",
    rateLabel: "Standalone noise reduction",
    rateValue: "1",
    rateSuffix: "/ min ($0.005)",
    steps: [
      {
        num: "01",
        title: "Upload audio or video as a zero-cost draft",
        engine: "WAV · MP3 · M4A · MP4 · MOV",
        detail:
          "Drop raw camera files or voice recordings directly in the browser or via parecut-mcp. Drafts cost 0 credits.",
      },
      {
        num: "02",
        title: "Run standalone DeepFilterNet3 denoise",
        engine: "DeepFilterNet3 · 48 kHz",
        detail:
          "Suppresses stationary and non-stationary background noise without synthetic resynthesis artifacts or robotic timbre.",
      },
      {
        num: "03",
        title: "A/B audition & fine-tune with free Studio FX",
        engine: "Real-time Web Audio · 0 credits",
        detail:
          "Toggle between original and denoised tracks in sync, add high-pass filtering, gentle noise gate, EQ, or loudness normalization in real time, and export 48 kHz WAV or MP3.",
      },
    ],
    highlights: [
      {
        title: "Built for good mics in imperfect rooms",
        body: "Unlike heavy generative enhancers that overwrite your microphone's character, standalone noise reduction keeps your natural voice intact.",
      },
      {
        title: "1 credit per audio minute",
        body: "Clean a 30-minute interview for 30 credits ($0.15). Failed jobs refund automatically, and your 100 free signup credits cover 100 minutes of noise reduction.",
      },
      {
        title: "Upgrade to AI Enhance only when needed",
        body: "If a clip also has heavy room echo or muffled mic audio, layer AI Enhancement + De-Reverb as a second non-destructive track and compare side by side.",
      },
    ],
    faqs: [
      {
        q: "What types of background noise does Parecut remove?",
        a: "Parecut's standalone Noise Reduction stage uses DeepFilterNet3 to suppress HVAC hum, air conditioner noise, laptop fans, room hiss, street rumble, and mic handling noise while preserving natural vocal transients.",
      },
      {
        q: "Will noise reduction make my voice sound robotic?",
        a: "No. Unlike aggressive full-resynthesis models, standalone DeepFilterNet3 targets stationary and non-stationary background noise without rebuilding your voice, making it ideal when you already recorded on a solid microphone.",
      },
      {
        q: "How much does AI noise reduction cost on Parecut?",
        a: "Standalone noise reduction costs 1 credit per audio minute ($0.005/min at base rates), with 100 free credits on signup and automatic refunds if a job ever fails.",
      },
    ],
  },
  "audio-enhancement": {
    slug: "audio-enhancement",
    navLabel: "Audio Enhancement",
    seoTitle:
      "AI Audio Enhancement & Voice Restoration (48 kHz De-Reverb + Studio Polish) | Parecut",
    seoDescription:
      "Restore muffled or echoey speech into broadcast-ready 48 kHz condenser-mic audio. Combines DeepFilterNet3, UVR De-Reverb, Sidon 48 kHz, and real-time Studio FX with no subscription.",
    eyebrow: "AI Audio Enhancement · 48 kHz Voice Restoration",
    h1: "Restore muffled, echoey recordings to 48 kHz studio clarity.",
    lead: "One standalone chain built for real-world shoots: DeepFilterNet3 noise suppression, UVR De-Reverb room echo removal, Sidon v0.1 48 kHz full-band speech restoration, and warm condenser-mic voicing.",
    rateLabel: "AI Enhance (with De-Reverb)",
    rateValue: "3–4",
    rateSuffix: "/ min",
    steps: [
      {
        num: "01",
        title: "Clean noise floor first",
        engine: "DeepFilterNet3",
        detail:
          "Strips background hiss, fan noise, and low-end rumble before restoration so noise isn't amplified.",
      },
      {
        num: "02",
        title: "Strip room echo & reflections",
        engine: "UVR De-Reverb (optional toggle)",
        detail:
          "Removes boxy, echoey room acoustics from untreated offices, conference rooms, and on-location interviews.",
      },
      {
        num: "03",
        title: "48 kHz speech restoration & condenser finish",
        engine: "Sidon v0.1 + Condenser voicing",
        detail:
          "Rebuilds full-band 48 kHz vocal clarity, lets you choose your mix percentage, and finishes with warm condenser voicing normalized to broadcast loudness.",
      },
    ],
    highlights: [
      {
        title: "Mix control + non-destructive stem blending",
        body: "Set your AI enhancement mix before running, or blend the Enhanced stem with the Denoised stem on the timeline using real-time Studio FX at zero extra cost.",
      },
      {
        title: "Multilingual voice preservation",
        body: "Sidon v0.1 restores English, Arabic, and mixed-language speech cleanly without breaking consonants or accent nuance.",
      },
      {
        title: "Export 48 kHz lossless WAV for post",
        body: "Download production-ready 48 kHz WAV or 192 kbps MP3 stems straight for DaVinci Resolve, Premiere Pro, or podcast hosts.",
      },
    ],
    faqs: [
      {
        q: "What is inside Parecut's AI audio enhancement chain?",
        a: "AI Enhancement runs four stages in one click: DeepFilterNet3 noise suppression, optional UVR De-Reverb room echo removal, Sidon v0.1 48 kHz full-band speech restoration, and warm condenser-mic voicing with two-pass loudness normalization.",
      },
      {
        q: "Can I export lossless 48 kHz WAV audio for DaVinci Resolve or Premiere Pro?",
        a: "Yes. Choose lossless 48 kHz WAV or 192 kbps MP3 before running any restoration stage, and download the master stem or merged Studio FX mix straight into your NLE.",
      },
      {
        q: "Can I adjust the blend between raw and AI-enhanced audio?",
        a: "Yes. Control the AI enhancement mix percentage before running, or keep both the Denoised and Enhanced stems on the timeline and blend them freely with real-time Studio FX and stem merging at zero extra credits.",
      },
    ],
  },
  "arabic-transcription": {
    slug: "arabic-transcription",
    navLabel: "Arabic ASR",
    seoTitle:
      "Arabic & English Bilingual Audio Transcription, SRT Captions & Rough Cuts | Parecut",
    seoDescription:
      "Accurate colloquial Arabic (Egyptian, Gulf, Levantine, Maghrebi, Iraqi, MSA) and English code-switched transcription with speaker diarization, inline SRT editing, and ROUGH-CUT.md.",
    eyebrow: "Bilingual ASR · 6 Arabic Dialects + English",
    h1: "Colloquial Arabic & English transcription that keeps both scripts right.",
    lead: "Dual-pass dialectal Arabic ASR and WhisperX English edited by DeepSeek so code-switched technical terms stay in English, Egyptian or Gulf Arabic stays natural, and every word snaps to your timeline frame rate.",
    rateLabel: "Transcribe + speaker diarization + rough cut",
    rateValue: "2–3",
    rateSuffix: "/ min",
    steps: [
      {
        num: "01",
        title: "Speaker diarization",
        engine: "Nemotron-3",
        detail:
          "Identifies every speaker turn automatically so captions and rough cuts carry clean speaker attribution.",
      },
      {
        num: "02",
        title: "Dual-pass Arabic dialect + English ASR",
        engine: "Dialectal Arabic + WhisperX + DeepSeek",
        detail:
          "Runs dedicated passes for Egyptian, Gulf, Levantine, Maghrebi, Iraqi, MSA, and English, then resolves code-switching with DeepSeek so English terms are never mangled into Arabic letters.",
      },
      {
        num: "03",
        title: "10 ms waveform snapping & rough-cut export",
        engine: "ROUGH-CUT.md · SRT · VTT",
        detail:
          "Snaps word edges to real audio boundaries with SMPTE timecodes, lets you edit captions inline or mark off-camera feeders, and regenerates SRT and ROUGH-CUT.md instantly.",
      },
    ],
    highlights: [
      {
        title: "6 Arabic dialects + Auto + English",
        body: "Egyptian (مصري), Gulf (خليجي), Levantine (شامي), Maghrebi (مغاربي), Iraqi (عراقي), MSA (فصحى), and English in any single or bilingual combination.",
      },
      {
        title: "Inline caption editor synced to ROUGH-CUT.md",
        body: "Fix any word directly in the timeline caption viewer — your edits persist straight to downloadable SRT captions and the regenerated ROUGH-CUT.md.",
      },
      {
        title: "Automate via MCP",
        body: "Let any MCP-compatible AI agent upload recordings, transcribe Arabic + English, pull ROUGH-CUT.md into context, and edit speaker roles automatically.",
      },
    ],
    faqs: [
      {
        q: "Which Arabic dialects does Parecut transcribe accurately?",
        a: "Parecut supports Egyptian, Gulf, Levantine, Maghrebi, Iraqi, Modern Standard Arabic (MSA), and Auto detection, using a dialect-tuned Arabic ASR model rather than forcing colloquial speech into formal MSA.",
      },
      {
        q: "How does Parecut handle mixed Arabic and English code-switching?",
        a: "When you select both Arabic and English, Parecut runs dedicated Arabic and English WhisperX passes over shared time windows and merges them with DeepSeek context editing so English terms stay in English script and Arabic stays colloquial.",
      },
      {
        q: "Can I edit captions and export SRT or ROUGH-CUT.md?",
        a: "Yes. Every word is snapped to a 10 ms waveform loudness map with SMPTE timecodes. Edit captions inline in the viewer, assign speaker roles, and download updated SRT, VTT, or ROUGH-CUT.md files.",
      },
    ],
  },
};

const ALL_SOLUTIONS: Array<{ slug: SeoFeatureSlug; label: string }> = [
  { slug: "podcast-audio-enhancer", label: "Podcast Audio Enhancer" },
  { slug: "noise-reduction", label: "Noise Reduction" },
  { slug: "audio-enhancement", label: "Audio Enhancement" },
  { slug: "arabic-transcription", label: "Arabic & English ASR" },
];

export default function FeatureSeoPage({ slug }: { slug: SeoFeatureSlug }) {
  const { me } = useAuth();
  const page = FEATURE_PAGES[slug];

  usePageSeo({
    title: page.seoTitle,
    description: page.seoDescription,
    canonicalPath: `/${page.slug}`,
  });

  return (
    <div className="min-h-screen overflow-x-clip bg-surface text-on-surface antialiased">
      <header className="sticky top-0 z-30 border-b border-outline-variant/60 bg-surface/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-6 md:grid md:grid-cols-[1fr_auto_1fr]">
          <Link to="/" className="shrink-0 justify-self-start">
            <img
              src="/brand/login-logo.png"
              alt="Parecut"
              width={572}
              height={600}
              decoding="async"
              className="h-9 w-auto"
            />
          </Link>

          <nav
            aria-label="Solutions navigation"
            className="hidden items-center justify-center gap-0.5 text-[14px] text-on-surface-variant md:flex"
          >
            <Link
              to="/"
              className="rounded-full px-3.5 py-2 transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
            >
              Overview
            </Link>
            {ALL_SOLUTIONS.map((item) => (
              <Link
                key={item.slug}
                to={`/${item.slug}`}
                aria-current={item.slug === slug ? "page" : undefined}
                className={`rounded-full px-3.5 py-2 transition-colors duration-150 ease-standard ${
                  item.slug === slug
                    ? "bg-surface-container-high font-medium text-on-surface"
                    : "hover:bg-surface-container-high hover:text-on-surface"
                }`}
              >
                {FEATURE_PAGES[item.slug].navLabel}
              </Link>
            ))}
            <Link
              to="/mcp"
              onMouseEnter={prefetchMcpDocs}
              onFocus={prefetchMcpDocs}
              className="rounded-full px-3.5 py-2 transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
            >
              MCP
            </Link>
          </nav>

          <div className="flex items-center justify-end gap-2 justify-self-end">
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
                  Start free
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main>
        <section className="border-b border-outline-variant/60 px-6 py-16 sm:py-24">
          <div className="mx-auto max-w-3xl text-center">
            <p className="font-mono text-[12px] text-on-surface-variant">
              {page.eyebrow}
            </p>
            <h1 className="mt-4 text-[40px] font-semibold leading-[1.06] tracking-[-0.03em] sm:text-[56px]">
              {page.h1}
            </h1>
            <p className="mx-auto mt-5 max-w-[58ch] text-[16px] leading-[1.65] text-on-surface-variant sm:text-[18px]">
              {page.lead}
            </p>

            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <Link
                to={me ? "/new" : "/register"}
                className="inline-flex h-12 items-center gap-2 rounded-full bg-primary px-7 text-[15px] font-medium text-on-primary transition-colors duration-150 ease-standard hover:bg-[#dcdcdc] active:bg-[#c9c9c9]"
              >
                {me ? "New project" : "Start free with 100 credits"}
                <Icon name="arrow_forward" size={18} />
              </Link>
              <Link
                to="/mcp"
                onMouseEnter={prefetchMcpDocs}
                onFocus={prefetchMcpDocs}
                className="inline-flex h-12 items-center rounded-full border border-outline px-6 text-[15px] font-medium text-on-surface transition-colors duration-150 ease-standard hover:bg-surface-container-high"
              >
                Automate via MCP
              </Link>
            </div>

            <div className="mx-auto mt-10 inline-flex flex-wrap items-center justify-center gap-3 rounded-2xl border border-outline-variant bg-surface-container-low px-5 py-3 text-[13px] text-on-surface-variant">
              <span>{page.rateLabel}:</span>
              <CreditAmount
                value={page.rateValue}
                suffix={page.rateSuffix}
                size={13}
                className="font-mono font-medium text-on-surface"
              />
              <span aria-hidden="true" className="text-outline">
                ·
              </span>
              <span className="font-mono text-[12px]">
                No subscription · Credits never expire
              </span>
            </div>
          </div>
        </section>

        <section className="border-b border-outline-variant/60 px-6 py-16 sm:py-24">
          <div className="mx-auto max-w-5xl">
            <div className="mx-auto max-w-2xl text-center">
              <p className="font-mono text-[12px] text-on-surface-variant">
                Pipeline stages
              </p>
              <h2 className="mt-3 text-[30px] font-semibold leading-[1.12] tracking-[-0.02em] sm:text-[38px]">
                How Parecut processes your audio.
              </h2>
            </div>

            <ol className="mt-12 divide-y divide-outline-variant overflow-hidden rounded-3xl border border-outline-variant bg-surface-container">
              {page.steps.map((step) => (
                <li
                  key={step.num}
                  className="grid gap-3 px-6 py-5 sm:grid-cols-[2.5rem_1fr] sm:px-8 sm:py-6"
                >
                  <span className="font-mono text-[13px] text-on-surface-variant">
                    {step.num}
                  </span>
                  <div>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h3 className="text-[16px] font-medium text-on-surface">
                        {step.title}
                      </h3>
                      <span className="font-mono text-[12px] text-on-surface-variant">
                        {step.engine}
                      </span>
                    </div>
                    <p className="mt-2 max-w-[64ch] text-[14px] leading-6 text-on-surface-variant">
                      {step.detail}
                    </p>
                  </div>
                </li>
              ))}
            </ol>

            <div className="mt-8 grid gap-5 md:grid-cols-3">
              {page.highlights.map((item) => (
                <div
                  key={item.title}
                  className="rounded-2xl border border-outline-variant bg-surface-container-low p-6"
                >
                  <h3 className="text-[16px] font-medium text-on-surface">
                    {item.title}
                  </h3>
                  <p className="mt-2 text-[14px] leading-6 text-on-surface-variant">
                    {item.body}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="border-b border-outline-variant/60 px-6 py-16 sm:py-24">
          <div className="mx-auto max-w-4xl">
            <div className="mx-auto max-w-2xl text-center">
              <p className="font-mono text-[12px] text-on-surface-variant">
                Frequently asked questions
              </p>
              <h2 className="mt-3 text-[30px] font-semibold leading-[1.12] tracking-[-0.02em] sm:text-[38px]">
                Common questions, direct answers.
              </h2>
            </div>

            <dl className="mt-12 divide-y divide-outline-variant overflow-hidden rounded-3xl border border-outline-variant bg-surface-container">
              {page.faqs.map((faq) => (
                <div key={faq.q} className="px-6 py-6 sm:px-8">
                  <dt className="text-[16px] font-medium text-on-surface">
                    {faq.q}
                  </dt>
                  <dd className="mt-2 text-[14px] leading-6 text-on-surface-variant">
                    {faq.a}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section className="px-6 py-16 sm:py-24">
          <div className="mx-auto max-w-5xl rounded-3xl border border-outline-variant bg-surface-container px-8 py-14 text-center sm:px-14 sm:py-20">
            <h2 className="text-[32px] font-semibold leading-[1.1] tracking-[-0.025em] sm:text-[44px]">
              Test it on your own recording.
            </h2>
            <p className="mx-auto mt-4 max-w-[48ch] text-[15px] leading-6 text-on-surface-variant">
              Every new account starts with 100 free credits and automatic
              refunds on failed jobs. No card required.
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <Link
                to={me ? "/new" : "/register"}
                className="inline-flex h-12 items-center gap-2 rounded-full bg-primary px-7 text-[15px] font-medium text-on-primary transition-colors duration-150 ease-standard hover:bg-[#dcdcdc] active:bg-[#c9c9c9]"
              >
                {me ? "Upload audio" : "Create free account"}
                <Icon name="arrow_forward" size={18} />
              </Link>
              <Link
                to="/"
                className="inline-flex h-12 items-center rounded-full border border-outline px-6 text-[15px] font-medium text-on-surface transition-colors duration-150 ease-standard hover:bg-surface-container-high"
              >
                Explore full suite
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-outline-variant/60 bg-surface">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-8 text-[13px] text-on-surface-variant">
          <div className="flex flex-wrap items-center gap-4">
            <Link
              to="/"
              className="font-mono text-[12px] tracking-[0.22em] text-on-surface"
            >
              PARECUT
            </Link>
            <a
              href="mailto:hello@parecut.com"
              className="transition-colors duration-150 ease-standard hover:text-on-surface"
            >
              hello@parecut.com
            </a>
          </div>
          <nav
            aria-label="Footer navigation"
            className="flex flex-wrap items-center gap-5"
          >
            {ALL_SOLUTIONS.map((item) => (
              <Link
                key={item.slug}
                to={`/${item.slug}`}
                className="transition-colors duration-150 ease-standard hover:text-on-surface"
              >
                {item.label}
              </Link>
            ))}
            <Link
              to="/mcp"
              onMouseEnter={prefetchMcpDocs}
              onFocus={prefetchMcpDocs}
              className="transition-colors duration-150 ease-standard hover:text-on-surface"
            >
              MCP Guide
            </Link>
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
          </nav>
        </div>
      </footer>
    </div>
  );
}
