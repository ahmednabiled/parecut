import asyncio
import json
import logging
from typing import Any

import httpx

from app.config import Settings
from parecut_engine.schemas import Transcript, TranscriptSegment, TranscriptWord

logger = logging.getLogger(__name__)

_CHUNK_SIZE = 50
_MAX_CONCURRENCY = 4
_OVERLAP_PAD_SECONDS = 0.35

_SYSTEM_PROMPT = """You are an expert bilingual Arabic & English audio transcript editor and hallucination filter for video editing (DaVinci Resolve / Premiere Pro).

You receive a JSON array of time-aligned transcript segments from WhisperX. Each item has:
- "i": integer segment index (preserve exactly)
- "s": start time in seconds
- "e": end time in seconds
- "t": current transcript text
- Optional "ar": raw Arabic WhisperX pass overlapping this time range
- Optional "en": raw English WhisperX pass overlapping this time range

Your job for EVERY segment:
1. HALLUCINATION REMOVAL ("drop": true):
   Mark "drop": true ONLY if the segment is clearly a Whisper hallucination or non-speech artifact, such as:
   - YouTube/subtitle boilerplate ("اشتركوا في القناة", "لا تنسوا الاشتراك", "ترجمة نانسي قنقر", "شكراً للمشاهدة", "Thank you for watching", "Subtitles by", "Amara.org", "MBC", "Captioning by")
   - Stuck repetition loops ("نعم نعم نعم نعم", "the the the the", repeated meaningless syllables)
   - Pure gibberish/garbled non-speech tokens.
   Do NOT drop real speech, even short affirmations or natural pauses.

2. DUAL-PASS ARABIC + ENGLISH MERGE (when both "ar" and "en" are provided):
   Compare "ar" and "en" side-by-side for that exact moment and produce the single most accurate natural sentence:
   - Keep spoken Arabic words in clean Arabic script (respecting the speaker's dialect: Egyptian, Gulf, Levantine, or MSA — NEVER translate dialect into MSA or English).
   - Keep spoken English words, technical terms, and brand names in proper English spelling (e.g. "DaVinci Resolve", "audio enhancement", "Premiere Pro", "API") instead of phonetic Arabic transliteration.
   - If the entire segment was clearly spoken in one language, use the cleaner pass and discard the garbled other-language pass.

3. ACCURACY CLEANUP:
   - Fix obvious ASR mishearings, split/merged words, and punctuation using surrounding context.
   - NEVER invent new sentences, NEVER summarize, NEVER translate, and NEVER change the speaker's meaning or dialect.

Return ONLY valid JSON matching this exact schema:
{"segments": [{"i": 0, "t": "cleaned text", "drop": false}]}
Include every input index "i" exactly once."""


def _overlapping_pass_text(
    pass_items: list[dict[str, Any]], start: float, end: float
) -> str:
    lo = start - _OVERLAP_PAD_SECONDS
    hi = end + _OVERLAP_PAD_SECONDS
    matched: list[str] = []
    for item in pass_items:
        if not isinstance(item, dict):
            continue
        try:
            item_start = float(item.get("start", 0.0))
            item_end = float(item.get("end", 0.0))
        except (TypeError, ValueError):
            continue
        if item_end >= lo and item_start <= hi:
            text = str(item.get("text") or "").strip()
            if text:
                matched.append(text)
    return " ".join(matched).strip()


def _realign_segment_words(
    segment: TranscriptSegment, new_text: str
) -> list[TranscriptWord]:
    tokens = [tok for tok in new_text.split() if tok]
    if not tokens:
        return []

    existing = segment.words or []
    if len(existing) == len(tokens):
        return [
            TranscriptWord(start=word.start, end=word.end, text=tok)
            for word, tok in zip(existing, tokens)
        ]

    span_start = existing[0].start if existing else segment.start
    span_end = existing[-1].end if existing else segment.end
    duration = max(0.02, span_end - span_start)
    weights = [max(1, len(tok)) for tok in tokens]
    total_weight = float(sum(weights))

    rebuilt: list[TranscriptWord] = []
    cursor = span_start
    for idx, (tok, weight) in enumerate(zip(tokens, weights)):
        if idx == len(tokens) - 1:
            word_end = max(cursor, span_end)
        else:
            word_end = round(cursor + duration * (weight / total_weight), 3)
        rebuilt.append(
            TranscriptWord(
                start=round(cursor, 3),
                end=round(max(cursor, word_end), 3),
                text=tok,
            )
        )
        cursor = word_end
    return rebuilt


async def _refine_chunk(
    client: httpx.AsyncClient,
    chunk_items: list[dict[str, Any]],
    *,
    languages: list[str],
    arabic_dialect: str | None,
    settings: Settings,
) -> dict[int, tuple[str, bool]]:
    base_url = settings.deepseek_base_url.rstrip("/")
    user_payload = {
        "languages": languages,
        "arabic_dialect": arabic_dialect or "auto",
        "segments": chunk_items,
    }
    response = await client.post(
        f"{base_url}/chat/completions",
        headers={
            "Authorization": f"Bearer {settings.deepseek_api_key}",
            "Content-Type": "application/json",
        },
        json={
            "model": settings.deepseek_model,
            "temperature": 0.1,
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": _SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": json.dumps(user_payload, ensure_ascii=False),
                },
            ],
        },
        timeout=settings.deepseek_timeout_seconds,
    )
    response.raise_for_status()
    body = response.json()
    content = (
        body.get("choices", [{}])[0]
        .get("message", {})
        .get("content", "")
    )
    parsed = json.loads(content)
    raw_segments = parsed.get("segments")
    if not isinstance(raw_segments, list):
        return {}

    updates: dict[int, tuple[str, bool]] = {}
    for entry in raw_segments:
        if not isinstance(entry, dict):
            continue
        idx = entry.get("i")
        if not isinstance(idx, int):
            continue
        text = str(entry.get("t") or "").strip()
        drop = bool(entry.get("drop", False))
        updates[idx] = (text, drop)
    return updates


async def refine_transcript_with_deepseek(
    transcript: Transcript,
    *,
    languages: list[str] | None,
    arabic_dialect: str | None,
    settings: Settings,
    language_passes: dict[str, list[dict[str, Any]]] | None = None,
    client: httpx.AsyncClient | None = None,
) -> Transcript:
    """Clean WhisperX transcript with DeepSeek: remove hallucinations, fix dialect/code-switching, and fuse AR+EN passes."""
    if not settings.is_deepseek_enabled() or not transcript.segments:
        return transcript

    selected_langs = list(dict.fromkeys(languages or ["en"]))
    ar_pass = (
        language_passes.get("ar")
        if isinstance(language_passes, dict) and isinstance(language_passes.get("ar"), list)
        else None
    )
    en_pass = (
        language_passes.get("en")
        if isinstance(language_passes, dict) and isinstance(language_passes.get("en"), list)
        else None
    )

    items: list[dict[str, Any]] = []
    for idx, seg in enumerate(transcript.segments):
        item: dict[str, Any] = {
            "i": idx,
            "s": round(seg.start, 2),
            "e": round(seg.end, 2),
            "t": seg.text.strip(),
        }
        if ar_pass:
            ar_text = _overlapping_pass_text(ar_pass, seg.start, seg.end)
            if ar_text:
                item["ar"] = ar_text
        if en_pass:
            en_text = _overlapping_pass_text(en_pass, seg.start, seg.end)
            if en_text:
                item["en"] = en_text
        items.append(item)

    chunks = [
        items[i : i + _CHUNK_SIZE] for i in range(0, len(items), _CHUNK_SIZE)
    ]
    semaphore = asyncio.Semaphore(_MAX_CONCURRENCY)
    updates: dict[int, tuple[str, bool]] = {}

    owns_client = client is None
    http = client or httpx.AsyncClient()
    try:
        async def _run_one(chunk: list[dict[str, Any]]) -> dict[int, tuple[str, bool]]:
            async with semaphore:
                try:
                    return await _refine_chunk(
                        http,
                        chunk,
                        languages=selected_langs,
                        arabic_dialect=arabic_dialect,
                        settings=settings,
                    )
                except Exception as exc:
                    logger.warning(
                        "DeepSeek transcript cleanup chunk failed; keeping raw WhisperX text: %s",
                        exc,
                    )
                    return {}

        results = await asyncio.gather(*(_run_one(c) for c in chunks))
        for part in results:
            updates.update(part)
    finally:
        if owns_client:
            await http.aclose()

    if not updates:
        return transcript

    refined_segments: list[TranscriptSegment] = []
    for idx, seg in enumerate(transcript.segments):
        if idx not in updates:
            refined_segments.append(seg)
            continue
        new_text, drop = updates[idx]
        if drop or not new_text:
            continue
        if new_text == seg.text.strip():
            refined_segments.append(seg)
            continue
        refined_segments.append(
            TranscriptSegment(
                speaker=seg.speaker,
                start=seg.start,
                end=seg.end,
                text=new_text,
                words=_realign_segment_words(seg, new_text),
            )
        )

    speakers = sorted({seg.speaker for seg in refined_segments})
    return Transcript(speakers=speakers, segments=refined_segments)
