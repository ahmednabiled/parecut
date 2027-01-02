"""Server-side route-aware SEO metadata, JSON-LD structured data, and crawler fallback."""

from __future__ import annotations

from dataclasses import dataclass
import html
import json
import re
from typing import Any

SITE_ORIGIN = "https://parecut.com"
OG_IMAGE_URL = f"{SITE_ORIGIN}/brand/cover.webp"
LOGO_URL = f"{SITE_ORIGIN}/brand/login-logo.png"

_META_BLOCK_RE = re.compile(
    r"<!-- SEO_META_START -->.*?<!-- SEO_META_END -->", re.DOTALL
)


@dataclass(frozen=True)
class RouteSeo:
    path: str
    title: str
    description: str
    canonical_path: str
    robots: str = "index, follow"
    og_type: str = "website"
    faqs: tuple[tuple[str, str], ...] = ()
    noscript_heading: str = ""
    noscript_summary: str = ""


HOME_FAQS: tuple[tuple[str, str], ...] = (
    (
        "How does Parecut's AI audio enhancement compare to podcast studio mics?",
        "Parecut chains DeepFilterNet3 noise reduction, UVR De-Reverb room echo removal, Sidon 48 kHz speech restoration, and warm condenser-mic voicing with two-pass loudness normalization (-16 LUFS), turning laptop or field recordings into broadcast-ready 48 kHz WAV or MP3 masters.",
    ),
    (
        "Can I remove background noise without altering my microphone tone?",
        "Yes. Noise reduction runs as its own standalone DeepFilterNet3 pass (1 credit per audio minute) so recordings made on a good microphone keep their natural character while room hum, fan noise, and handling noise are removed.",
    ),
    (
        "How much does Parecut cost? Is there a monthly subscription?",
        "No subscription is required. New accounts start with 100 free credits (no card required). Pay-as-you-go packs start at 200 credits per $1 and never expire. Enhancing (with De-Reverb) and transcribing a 10-minute podcast or video costs 60 credits ($0.30). Real-time Studio FX and stem merging are free.",
    ),
    (
        "Does Parecut support Arabic and English mixed podcast transcription?",
        "Yes. Parecut runs dual-pass dialectal Arabic ASR (Egyptian, Gulf, Levantine, Maghrebi, Iraqi, MSA, or Auto) alongside WhisperX English, context-edited by DeepSeek so English terms stay in Latin script, paired with Nemotron-3 speaker diarization and frame-accurate ROUGH-CUT.md / SRT exports.",
    ),
    (
        "Can I automate Parecut from an AI agent?",
        "Yes. Install the zero-dependency parecut-mcp server (npx -y parecut-mcp) with any MCP-compatible AI agent to upload local audio/video, run noise reduction, audio enhancement, or transcription, inspect ROUGH-CUT.md, and save finished stems back to disk.",
    ),
)

PODCAST_FAQS: tuple[tuple[str, str], ...] = (
    (
        "How do I make a podcast recorded in an echoey room sound like a studio?",
        "Upload your podcast audio or video as a free draft, then run AI Enhance with De-Reverb enabled. Parecut strips background noise with DeepFilterNet3, removes room reflections with UVR De-Reverb, restores full-band 48 kHz speech with Sidon, and applies condenser voicing normalized to -16 LUFS.",
    ),
    (
        "Can I blend the enhanced podcast track with the noise-reduced track?",
        "Yes. Parecut's non-destructive NLE timeline lets you audition tracks in sync, dial per-track real-time Studio FX (EQ, de-esser, gate, compressor, limiter) at 0 credits, and marquee-select multiple stems to merge a custom blend.",
    ),
    (
        "Does Parecut separate podcast hosts and guests into individual tracks?",
        "Yes. Speaker separation uses Nemotron-3 diarization to identify each speaker turn and export gated per-speaker stems (speaker_00, speaker_01, etc.), and speaker roles let you remove off-camera interviewer prompts from ROUGH-CUT.md.",
    ),
)

NOISE_REDUCTION_FAQS: tuple[tuple[str, str], ...] = (
    (
        "What types of background noise does Parecut remove?",
        "Parecut's standalone Noise Reduction stage uses DeepFilterNet3 to suppress HVAC hum, air conditioner noise, laptop fans, room hiss, street rumble, and mic handling noise while preserving natural vocal transients.",
    ),
    (
        "Will noise reduction make my voice sound robotic?",
        "No. Unlike aggressive full-resynthesis models, standalone DeepFilterNet3 targets stationary and non-stationary background noise without rebuilding your voice, making it ideal when you already recorded on a solid microphone.",
    ),
    (
        "How much does AI noise reduction cost on Parecut?",
        "Standalone noise reduction costs 1 credit per audio minute ($0.005/min at base rates), with 100 free credits on signup and automatic refunds if a job ever fails.",
    ),
)

AUDIO_ENHANCEMENT_FAQS: tuple[tuple[str, str], ...] = (
    (
        "What is inside Parecut's AI audio enhancement chain?",
        "AI Enhancement runs four stages in one click: DeepFilterNet3 noise suppression, optional UVR De-Reverb room echo removal, Sidon v0.1 48 kHz full-band speech restoration, and warm condenser-mic voicing with two-pass loudness normalization.",
    ),
    (
        "Can I export lossless 48 kHz WAV audio for DaVinci Resolve or Premiere Pro?",
        "Yes. Choose lossless 48 kHz WAV or 192 kbps MP3 before running any restoration stage, and download the master stem or merged Studio FX mix straight into your NLE.",
    ),
    (
        "Can I adjust the blend between raw and AI-enhanced audio?",
        "Yes. Control the AI enhancement mix percentage before running, or keep both the Denoised and Enhanced stems on the timeline and blend them freely with real-time Studio FX and stem merging at zero extra credits.",
    ),
)

ARABIC_TRANSCRIPTION_FAQS: tuple[tuple[str, str], ...] = (
    (
        "Which Arabic dialects does Parecut transcribe accurately?",
        "Parecut supports Egyptian, Gulf, Levantine, Maghrebi, Iraqi, Modern Standard Arabic (MSA), and Auto detection, using a dialect-tuned Arabic ASR model rather than forcing colloquial speech into formal MSA.",
    ),
    (
        "How does Parecut handle mixed Arabic and English code-switching?",
        "When you select both Arabic and English, Parecut runs dedicated Arabic and English WhisperX passes over shared time windows and merges them with DeepSeek context editing so English terms stay in English script and Arabic stays colloquial.",
    ),
    (
        "Can I edit captions and export SRT or ROUGH-CUT.md?",
        "Yes. Every word is snapped to a 10 ms waveform loudness map with SMPTE timecodes. Edit captions inline in the viewer, assign speaker roles, and download updated SRT, VTT, or ROUGH-CUT.md files.",
    ),
)

MCP_FAQS: tuple[tuple[str, str], ...] = (
    (
        "How do I connect parecut-mcp to my AI agent?",
        "Create a personal API key in Parecut Settings, add npx -y parecut-mcp to your MCP client configuration with PARECUT_API_KEY, and ask your agent to upload, enhance, transcribe, or download files from disk.",
    ),
    (
        "Does parecut-mcp work with any MCP client?",
        "Yes. parecut-mcp is a zero-dependency Node.js 18+ stdio JSON-RPC 2.0 server that works with any MCP-compatible AI agent, desktop app, or editor.",
    ),
)


PUBLIC_SEO_ROUTES: dict[str, RouteSeo] = {
    "/": RouteSeo(
        path="/",
        canonical_path="/",
        title="Parecut — AI Audio Enhancement, Podcast Noise Reduction & Rough-Cut Editor",
        description="Studio-grade AI audio enhancement, podcast noise reduction, room echo de-reverb, stem separation, and frame-accurate Arabic/English rough cuts. Start free with 100 credits.",
        faqs=HOME_FAQS,
        noscript_heading="Parecut — AI Audio Enhancement, Podcast Noise Reduction & Rough-Cut Editor",
        noscript_summary="Remove background noise with DeepFilterNet3, strip room echo with UVR De-Reverb, restore 48 kHz studio vocals with Sidon + condenser voicing, separate podcast stems and speakers, and export waveform-snapped ROUGH-CUT.md and SRT captions for DaVinci Resolve, Premiere Pro, and MCP-compatible AI agents.",
    ),
    "/podcast-audio-enhancer": RouteSeo(
        path="/podcast-audio-enhancer",
        canonical_path="/podcast-audio-enhancer",
        title="AI Podcast Audio Enhancer & Studio Noise Reduction | Parecut",
        description="Turn raw podcast recordings into warm, studio-condenser 48 kHz audio. Remove background noise and room echo, separate speakers, blend stems in real time, and export rough cuts from $0.03/min.",
        faqs=PODCAST_FAQS,
        noscript_heading="AI Podcast Audio Enhancer & Studio Noise Reduction",
        noscript_summary="Enhance podcast voices to 48 kHz studio quality with DeepFilterNet3 noise reduction, UVR De-Reverb, Sidon voice restoration, speaker separation, real-time Studio FX, and frame-accurate rough-cut transcripts. Pay as you go with 100 free credits.",
    ),
    "/noise-reduction": RouteSeo(
        path="/noise-reduction",
        canonical_path="/noise-reduction",
        title="AI Noise Reduction Online — Remove Background Noise from Audio & Video | Parecut",
        description="Remove background noise, HVAC hum, fan hiss, and room tone from audio or video with DeepFilterNet3 while preserving natural voice quality. 1 credit/min, 100 free credits on signup.",
        faqs=NOISE_REDUCTION_FAQS,
        noscript_heading="AI Noise Reduction for Audio & Video (DeepFilterNet3)",
        noscript_summary="Strip background noise, AC hum, fan hiss, and room tone without robotic artifacts. Export 48 kHz WAV or MP3 stems and fine-tune with free real-time Studio FX.",
    ),
    "/audio-enhancement": RouteSeo(
        path="/audio-enhancement",
        canonical_path="/audio-enhancement",
        title="AI Audio Enhancement & Voice Restoration (48 kHz De-Reverb + Studio Polish) | Parecut",
        description="Restore muffled or echoey speech into broadcast-ready 48 kHz condenser-mic audio. Combines DeepFilterNet3, UVR De-Reverb, Sidon 48 kHz, and real-time Studio FX with no subscription.",
        faqs=AUDIO_ENHANCEMENT_FAQS,
        noscript_heading="AI Audio Enhancement & 48 kHz Voice Restoration",
        noscript_summary="Remove noise and room reverb, reconstruct full-band 48 kHz vocal clarity with Sidon v0.1, finish with warm condenser voicing at -16 LUFS, and download lossless WAV or MP3.",
    ),
    "/arabic-transcription": RouteSeo(
        path="/arabic-transcription",
        canonical_path="/arabic-transcription",
        title="Arabic & English Bilingual Audio Transcription, SRT Captions & Rough Cuts | Parecut",
        description="Accurate colloquial Arabic (Egyptian, Gulf, Levantine, Maghrebi, Iraqi, MSA) and English code-switched transcription with speaker diarization, inline SRT editing, and ROUGH-CUT.md.",
        faqs=ARABIC_TRANSCRIPTION_FAQS,
        noscript_heading="Arabic & English Bilingual Transcription & Rough-Cut Preparation",
        noscript_summary="Dual-pass dialectal Arabic and WhisperX English ASR refined with DeepSeek context editing and Nemotron-3 speaker diarization. Word-level SMPTE timecodes snapped to the waveform.",
    ),
    "/mcp": RouteSeo(
        path="/mcp",
        canonical_path="/mcp",
        title="Parecut MCP Server (parecut-mcp) — AI Audio Enhancement & Transcription for AI Agents",
        description="Zero-dependency local MCP server (npx -y parecut-mcp) for any MCP-compatible AI agent. Upload local audio/video, run noise reduction, AI enhancement, or transcription, and download stems.",
        faqs=MCP_FAQS,
        noscript_heading="Parecut MCP Server (parecut-mcp)",
        noscript_summary="Connect any MCP-compatible AI agent to Parecut via npx -y parecut-mcp. Upload local audio/video from disk, run DeepFilterNet3 noise reduction, Sidon 48 kHz audio enhancement, stem separation, or Arabic/English transcription, and download processed stems back to disk.",
    ),
    "/terms": RouteSeo(
        path="/terms",
        canonical_path="/terms",
        title="Terms of Service | Parecut",
        description="Terms of Service for Parecut AI audio enhancement, noise reduction, and rough-cut preparation.",
    ),
    "/privacy": RouteSeo(
        path="/privacy",
        canonical_path="/privacy",
        title="Privacy Policy | Parecut",
        description="Privacy Policy explaining how Parecut handles uploaded audio/video files, transcripts, and account data.",
    ),
    "/refund": RouteSeo(
        path="/refund",
        canonical_path="/refund",
        title="Refund Policy | Parecut",
        description="Parecut credit refund policy, including automatic credit refunds for failed audio processing jobs.",
    ),
}

_NOINDEX_ROUTES: dict[str, RouteSeo] = {
    "/landing": RouteSeo(
        path="/landing",
        canonical_path="/",
        title=PUBLIC_SEO_ROUTES["/"].title,
        description=PUBLIC_SEO_ROUTES["/"].description,
        robots="noindex, follow",
    ),
    "/login": RouteSeo(
        path="/login",
        canonical_path="/login",
        title="Sign in | Parecut",
        description="Sign in to your Parecut account.",
        robots="noindex, nofollow",
    ),
    "/register": RouteSeo(
        path="/register",
        canonical_path="/register",
        title="Create free account | Parecut",
        description="Create a free Parecut account with 100 starter credits.",
        robots="noindex, nofollow",
    ),
    "/forgot-password": RouteSeo(
        path="/forgot-password",
        canonical_path="/forgot-password",
        title="Reset password | Parecut",
        description="Reset your Parecut account password.",
        robots="noindex, nofollow",
    ),
    "/reset-password": RouteSeo(
        path="/reset-password",
        canonical_path="/reset-password",
        title="Choose new password | Parecut",
        description="Set a new password for your Parecut account.",
        robots="noindex, nofollow",
    ),
}


def normalize_seo_path(raw_path: str) -> str:
    cleaned = "/" + raw_path.strip("/")
    return "/" if cleaned == "/" else cleaned


def resolve_route_seo(raw_path: str) -> RouteSeo:
    path = normalize_seo_path(raw_path)
    if path in PUBLIC_SEO_ROUTES:
        return PUBLIC_SEO_ROUTES[path]
    for prefix, entry in _NOINDEX_ROUTES.items():
        if path == prefix or path.startswith(prefix + "/"):
            return entry
    # Authenticated / dynamic app routes (e.g. /new, /billing, /settings, /jobs/:id)
    return RouteSeo(
        path=path,
        canonical_path="/",
        title="Parecut — AI Audio Engineering Workspace",
        description=PUBLIC_SEO_ROUTES["/"].description,
        robots="noindex, nofollow",
    )


def _json_ld_payload(seo: RouteSeo) -> list[dict[str, Any]]:
    if seo.robots.startswith("noindex"):
        return []

    canonical_url = f"{SITE_ORIGIN}{seo.canonical_path}"
    items: list[dict[str, Any]] = []

    if seo.canonical_path == "/":
        items.append(
            {
                "@context": "https://schema.org",
                "@type": "Organization",
                "name": "Parecut",
                "url": SITE_ORIGIN,
                "logo": LOGO_URL,
                "email": "mailto:hello@parecut.com",
            }
        )
        items.append(
            {
                "@context": "https://schema.org",
                "@type": "WebSite",
                "name": "Parecut",
                "url": SITE_ORIGIN,
            }
        )

    items.append(
        {
            "@context": "https://schema.org",
            "@type": "SoftwareApplication",
            "name": "Parecut",
            "applicationCategory": "MultimediaApplication",
            "operatingSystem": "Web, macOS, Windows, Linux",
            "url": canonical_url,
            "image": OG_IMAGE_URL,
            "description": seo.description,
            "featureList": [
                "AI Audio Enhancement (Sidon 48 kHz + Condenser Voicing)",
                "AI Background Noise Reduction (DeepFilterNet3)",
                "Room Echo De-Reverb (UVR De-Reverb)",
                "Podcast Stem and Speaker Separation (Demucs + Nemotron-3)",
                "Real-Time Browser Studio FX and Multi-Track Stem Merging",
                "Bilingual Arabic and English Transcription with ROUGH-CUT.md and SRT",
                "Local MCP Server (parecut-mcp) for AI Agents",
            ],
            "offers": {
                "@type": "Offer",
                "price": "0",
                "priceCurrency": "USD",
                "description": "100 free starter credits on signup; pay-as-you-go packs from $2 (200 credits per $1), credits never expire.",
            },
        }
    )

    if seo.canonical_path != "/":
        items.append(
            {
                "@context": "https://schema.org",
                "@type": "BreadcrumbList",
                "itemListElement": [
                    {
                        "@type": "ListItem",
                        "position": 1,
                        "name": "Parecut",
                        "item": f"{SITE_ORIGIN}/",
                    },
                    {
                        "@type": "ListItem",
                        "position": 2,
                        "name": seo.title.split("|")[0].strip(),
                        "item": canonical_url,
                    },
                ],
            }
        )

    if seo.faqs:
        items.append(
            {
                "@context": "https://schema.org",
                "@type": "FAQPage",
                "mainEntity": [
                    {
                        "@type": "Question",
                        "name": question,
                        "acceptedAnswer": {
                            "@type": "Answer",
                            "text": answer,
                        },
                    }
                    for question, answer in seo.faqs
                ],
            }
        )

    return items


def render_seo_html(template_html: str, raw_path: str) -> str:
    seo = resolve_route_seo(raw_path)
    canonical_url = f"{SITE_ORIGIN}{seo.canonical_path}"
    e_title = html.escape(seo.title, quote=True)
    e_desc = html.escape(seo.description, quote=True)
    e_robots = html.escape(seo.robots, quote=True)
    e_canonical = html.escape(canonical_url, quote=True)
    e_og_type = html.escape(seo.og_type, quote=True)
    e_image = html.escape(OG_IMAGE_URL, quote=True)

    ld_scripts = ""
    for block in _json_ld_payload(seo):
        serialized = json.dumps(block, ensure_ascii=False).replace("</", "<\\/")
        ld_scripts += f'\n    <script type="application/ld+json">{serialized}</script>'

    meta_block = (
        f"<!-- SEO_META_START -->\n"
        f"    <title>{e_title}</title>\n"
        f'    <meta name="description" content="{e_desc}" />\n'
        f'    <meta name="robots" content="{e_robots}" />\n'
        f'    <link rel="canonical" href="{e_canonical}" />\n'
        f'    <meta property="og:site_name" content="Parecut" />\n'
        f'    <meta property="og:type" content="{e_og_type}" />\n'
        f'    <meta property="og:url" content="{e_canonical}" />\n'
        f'    <meta property="og:title" content="{e_title}" />\n'
        f'    <meta property="og:description" content="{e_desc}" />\n'
        f'    <meta property="og:image" content="{e_image}" />\n'
        f'    <meta name="twitter:card" content="summary_large_image" />\n'
        f'    <meta name="twitter:title" content="{e_title}" />\n'
        f'    <meta name="twitter:description" content="{e_desc}" />\n'
        f'    <meta name="twitter:image" content="{e_image}" />'
        f"{ld_scripts}\n"
        f"    <!-- SEO_META_END -->"
    )

    rendered = _META_BLOCK_RE.sub(lambda _: meta_block, template_html, count=1)

    if seo.noscript_heading and seo.noscript_summary:
        faq_html = ""
        if seo.faqs:
            items_html = "".join(
                f"<div><h2>{html.escape(q)}</h2><p>{html.escape(a)}</p></div>"
                for q, a in seo.faqs
            )
            faq_html = f"<section>{items_html}</section>"
        noscript_block = (
            "<noscript><main>"
            f"<h1>{html.escape(seo.noscript_heading)}</h1>"
            f"<p>{html.escape(seo.noscript_summary)}</p>"
            f"{faq_html}"
            '<nav><a href="/">Home</a> · '
            '<a href="/podcast-audio-enhancer">Podcast Audio Enhancer</a> · '
            '<a href="/noise-reduction">AI Noise Reduction</a> · '
            '<a href="/audio-enhancement">AI Audio Enhancement</a> · '
            '<a href="/arabic-transcription">Arabic &amp; English Transcription</a> · '
            '<a href="/mcp">MCP Guide</a></nav>'
            "</main></noscript>"
        )
        rendered = rendered.replace("<!-- SEO_NOSCRIPT -->", noscript_block, 1)
    else:
        rendered = rendered.replace("<!-- SEO_NOSCRIPT -->", "", 1)

    return rendered
