import asyncio
import json
import logging
import random
import re
from collections import Counter
from typing import Any
from weakref import WeakKeyDictionary

import httpx

from app.config import Settings
from parecut_engine.schemas import Transcript, TranscriptSegment, TranscriptWord

logger = logging.getLogger(__name__)

_CHUNK_SIZE = 30
_MAX_CONCURRENCY = 4
_GLOBAL_MAX_CONCURRENCY = 12
_RETRY_DELAYS = (1.0, 2.5, 5.0)
_GLOBAL_SEMAPHORES: WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Semaphore] = (
    WeakKeyDictionary()
)


def _global_deepseek_semaphore() -> asyncio.Semaphore:
    loop = asyncio.get_running_loop()
    sem = _GLOBAL_SEMAPHORES.get(loop)
    if sem is None:
        sem = asyncio.Semaphore(_GLOBAL_MAX_CONCURRENCY)
        _GLOBAL_SEMAPHORES[loop] = sem
    return sem
_LOW_CONFIDENCE_DROP_THRESHOLD = 0.25
_WINDOW_PAD_SECONDS = 0.12
_WINDOW_MAX_SECONDS = 8.0
_WINDOW_PAUSE_SECONDS = 0.6
_CONTEXT_WORDS = 6
_MAX_WORDS_PER_SECOND = 7.0
_UNCOVERED_MIN_SECONDS = 1.0
_UNCOVERED_PAD_SECONDS = 0.25

_ARABIC_DIACRITICS_RE = re.compile(r"[\u064B-\u065F\u0670\u0640]")
_NON_WORD_RE = re.compile(r"[^\w\u0600-\u06FF]+", re.UNICODE)

_BOILERPLATE_PHRASES = (
    "اشتركوا في القناه",
    "اشترك في القناه",
    "اشترك بالقناه",
    "لا تنسوا الاشتراك",
    "لا تنسي الاشتراك",
    "شكرا للمشاهده",
    "ترجمه نانسي",
    "نانسي قنقر",
    "تابعونا علي",
    "thank you for watching",
    "thanks for watching",
    "thanks for listening",
    "thank you for listening",
    "we ll be right back",
    "see you next time",
    "bye bye",
    "mbc",
    "subtitles by",
    "amara org",
    "captioning by",
    "subscribe to my channel",
    "subscribe to the channel",
    "please subscribe",
)

_SYSTEM_PROMPT = """You are a sharp, native bilingual (Arabic + English) transcript editor. Read ALL windows together first to grasp the speaker's topic, argument, book/brand names, and exact code-switching style, then reconstruct the cleanest, most accurate transcript for every window [s, e].

Each item has:
- "i": window index (keep exact)
- "s", "e": start and end seconds
- "t": rough draft transcript (may contain phonetic duplicates or un-fixed ASR errors)
- Optional "ar" / "ar_conf": raw Arabic Whisper pass for [s, e]
- Optional "en" / "en_conf": raw English Whisper pass for [s, e]
- Optional "prev" / "next": adjacent context only (never copy words from "prev"/"next" into this window)

How to judge each window:
1. Trust context over raw ASR. Whisper often substitutes wrong homophones or mangles foreign words. Fix them directly using the full clip's context (e.g. "الاستثمار طويل الأقل" -> "الاستثمار طويل الأجل", "مش حاصر الاستثمار" -> "مش عصر الاستثمار", "ذي اثيكس اوف مال برودكشن" -> "The Ethics of Money Production", "That is my case" -> "I rest my case").
2. When "en" is in `languages`, write EVERY word spoken in English using English letters — never phonetic Arabic transliteration. That applies to full quotes, technical terms, brands/platforms ("Twitter", "TikTok", "graphic"), everyday loanwords ("quote", "thumbnail", "reference", "retweet", "make this"), AND tiny connector words ("and", "or", "of", "the", "but", "if", "this"). Never leave "أند"/"آند", "أور", "أوف", "بس" (when it's a duplicate of "buts"), "ثمب نيل", "ريفرنس", or "الكوت" when the speaker spoke English!
3. Keep genuine spoken Arabic words in Arabic script in the speaker's exact dialect (Egyptian, Gulf, Levantine, or MSA). Never translate Arabic into English or rewrite dialect into formal MSA.
4. Compare "ar" and "en" side-by-side and ignore opposing-pass hallucinations: when the speaker is speaking Arabic, the English pass often loops or loosely translates Arabic; when speaking English, the Arabic pass transliterates phonetically. Strip any phonetic duplicate word sitting next to its English spelling (e.g. "buts، بس" -> "buts", "أناليسس، analysis" -> "analysis", "أند، and" -> "and").
5. Only set "drop": true for clear non-speech hallucinations (YouTube/subtitle boilerplate like "اشتركوا في القناة", "Thank you for watching", "We'll be right back", "Subtitles by", "Amara.org", "MBC", stuck repetition loops, or pure gibberish). Never drop real speech.
6. Stay strictly inside window [s, e]; never invent sentences or copy from "prev"/"next".

Return ONLY valid JSON:
{"segments": [{"i": 0, "t": "cleaned text", "drop": false}]}
Include every input index "i" exactly once."""


def _normalize_text(text: str) -> str:
    cleaned = _ARABIC_DIACRITICS_RE.sub("", text.lower())
    cleaned = (
        cleaned.replace("أ", "ا")
        .replace("إ", "ا")
        .replace("آ", "ا")
        .replace("ى", "ي")
        .replace("ة", "ه")
    )
    cleaned = _NON_WORD_RE.sub(" ", cleaned)
    return " ".join(cleaned.split())


def _normalized_tokens(text: str) -> list[str]:
    norm = _normalize_text(text)
    return norm.split() if norm else []


def _is_repetition_loop(text: str) -> bool:
    tokens = _normalized_tokens(text)
    n = len(tokens)
    if n < 6:
        return False
    for k in range(1, 6):
        if n < k * 3:
            continue
        ngrams = [" ".join(tokens[i : i + k]) for i in range(n - k + 1)]
        top_count = Counter(ngrams).most_common(1)[0][1]
        if top_count >= 3 and (top_count * k / n) >= 0.60:
            return True
    return False


def _is_known_boilerplate(text: str) -> bool:
    norm = _normalize_text(text)
    if not norm:
        return True
    for phrase in _BOILERPLATE_PHRASES:
        if phrase in norm:
            # Only treat as boilerplate if the phrase makes up most of the window.
            if len(norm) <= len(phrase) + 18:
                return True
    return _is_repetition_loop(text)


def _multiset_containment(a_tokens: list[str], b_tokens: list[str]) -> float:
    if not a_tokens or not b_tokens:
        return 0.0
    ca = Counter(a_tokens)
    cb = Counter(b_tokens)
    shared = sum((ca & cb).values())
    return shared / float(min(len(a_tokens), len(b_tokens)))


def _covered_seconds(spans: list[tuple[float, float]]) -> float:
    if not spans:
        return 0.0
    ordered = sorted((min(s, e), max(s, e)) for s, e in spans if e > s)
    if not ordered:
        return 0.0
    merged_s, merged_e = ordered[0]
    total = 0.0
    for s, e in ordered[1:]:
        if s <= merged_e:
            merged_e = max(merged_e, e)
        else:
            total += merged_e - merged_s
            merged_s, merged_e = s, e
    total += merged_e - merged_s
    return round(total, 2)


def _subtract_intervals(
    base: list[tuple[float, float]],
    subtract: list[tuple[float, float]],
) -> list[tuple[float, float]]:
    if not base or not subtract:
        return list(base)
    ordered_sub = sorted((min(s, e), max(s, e)) for s, e in subtract if e > s)
    remaining: list[tuple[float, float]] = []
    for b_start, b_end in base:
        if b_end <= b_start:
            continue
        cur_start = b_start
        for s_start, s_end in ordered_sub:
            if s_end <= cur_start:
                continue
            if s_start >= b_end:
                break
            if s_start > cur_start:
                remaining.append((cur_start, s_start))
            cur_start = max(cur_start, s_end)
            if cur_start >= b_end:
                break
        if cur_start < b_end:
            remaining.append((cur_start, b_end))
    return remaining


def compute_uncovered_speech_warnings(
    speech_regions: list[Any] | None,
    transcript: Transcript,
    *,
    min_gap_seconds: float = _UNCOVERED_MIN_SECONDS,
    pad_seconds: float = _UNCOVERED_PAD_SECONDS,
) -> list[dict[str, Any]]:
    if not speech_regions:
        return []
    parsed_speech: list[tuple[float, float]] = []
    for item in speech_regions:
        if isinstance(item, (list, tuple)) and len(item) >= 2:
            try:
                s, e = float(item[0]), float(item[1])
            except (TypeError, ValueError):
                continue
            if e > s:
                parsed_speech.append((s, e))
    if not parsed_speech:
        return []

    covered = [
        (max(0.0, seg.start - pad_seconds), seg.end + pad_seconds)
        for seg in transcript.segments
        if seg.end > seg.start and seg.text.strip()
    ]
    leftovers = _subtract_intervals(parsed_speech, covered)
    uncovered = [
        (round(s, 2), round(e, 2))
        for s, e in leftovers
        if (e - s) >= min_gap_seconds
    ]
    if not uncovered:
        return []

    total_uncovered = round(sum(e - s for s, e in uncovered), 2)
    total_speech = _covered_seconds(parsed_speech)
    return [
        {
            "code": "uncovered_speech",
            "message": (
                f"Uncovered speech detected ({total_uncovered:.1f}s across "
                f"{len(uncovered)} range(s))."
            ),
            "uncovered_seconds": total_uncovered,
            "speech_seconds": total_speech,
            "ranges": [{"start": s, "end": e} for s, e in uncovered],
        }
    ]


def _extract_pass_words(
    pass_items: list[dict[str, Any]] | None,
) -> list[tuple[float, float, str, float]]:
    """Parse old and new language_passes formats into (start, end, word, confidence) tuples."""
    if not pass_items:
        return []
    words: list[tuple[float, float, str, float]] = []
    for item in pass_items:
        if not isinstance(item, dict):
            continue
        try:
            seg_start = float(item.get("start", 0.0))
            seg_end = float(item.get("end", seg_start))
        except (TypeError, ValueError):
            continue
        try:
            conf = float(item.get("confidence", 0.7))
        except (TypeError, ValueError):
            conf = 0.7

        raw_words = item.get("words")
        extracted_any = False
        if isinstance(raw_words, list):
            for entry in raw_words:
                ws = we = None
                wt = ""
                if isinstance(entry, (list, tuple)) and len(entry) >= 3:
                    ws, we, wt = entry[0], entry[1], str(entry[2]).strip()
                elif isinstance(entry, dict):
                    ws = entry.get("start")
                    we = entry.get("end")
                    wt = str(entry.get("text") or entry.get("word") or "").strip()
                if ws is None or we is None or not wt:
                    continue
                try:
                    ws_f = float(ws)
                    we_f = float(we)
                except (TypeError, ValueError):
                    continue
                words.append((ws_f, max(ws_f, we_f), wt, conf))
                extracted_any = True

        if extracted_any:
            continue

        # Backward-compatible fallback for older worker payloads without word timings:
        # distribute tokens proportionally across [seg_start, seg_end] so window slicing
        # only sends the words belonging to each ~8s row instead of repeating the whole block.
        text = str(item.get("text") or "").strip()
        tokens = [tok for tok in text.split() if tok]
        if not tokens:
            continue
        duration = max(0.02, seg_end - seg_start)
        weights = [max(1, len(tok)) for tok in tokens]
        total_weight = float(sum(weights))
        cursor = seg_start
        for idx, (tok, weight) in enumerate(zip(tokens, weights)):
            word_end = seg_end if idx == len(tokens) - 1 else cursor + duration * (weight / total_weight)
            words.append((round(cursor, 3), round(max(cursor, word_end), 3), tok, conf))
            cursor = word_end

    words.sort(key=lambda w: w[0])
    return words


def _window_pass_slice(
    pass_words: list[tuple[float, float, str, float]],
    start: float,
    end: float,
) -> tuple[str, float | None]:
    if not pass_words:
        return "", None
    lo = start - _WINDOW_PAD_SECONDS
    hi = end + _WINDOW_PAD_SECONDS
    matched: list[str] = []
    confs: list[float] = []
    for ws, we, wt, conf in pass_words:
        if we < lo:
            continue
        if ws > hi:
            break
        mid = 0.5 * (ws + we)
        if lo <= mid <= hi:
            matched.append(wt)
            confs.append(conf)
    if not matched:
        return "", None
    avg_conf = round(sum(confs) / len(confs), 3)
    return " ".join(matched).strip(), avg_conf


def _overlapping_pass_text(
    pass_items: list[dict[str, Any]], start: float, end: float
) -> str:
    """Window-scoped helper retained for callers/tests expecting text directly."""
    text, _ = _window_pass_slice(_extract_pass_words(pass_items), start, end)
    return text


def _build_working_segments(
    transcript: Transcript,
    ar_words: list[tuple[float, float, str, float]],
    en_words: list[tuple[float, float, str, float]],
) -> tuple[list[TranscriptSegment], int]:
    """Ensure every time region where either pass heard speech has a row for the LLM."""
    base_segments = list(transcript.segments)
    covered = [
        (max(0.0, seg.start - 0.35), seg.end + 0.35)
        for seg in base_segments
        if seg.text.strip()
    ]
    default_speaker = (
        base_segments[0].speaker
        if base_segments
        else (transcript.speakers[0] if transcript.speakers else "SPEAKER_01")
    )

    # Collect uncovered words from each pass separately, preferring the pass with more
    # uncovered coverage inside each gap, while still sending BOTH passes to the LLM.
    uncovered_by_pass: list[tuple[float, list[tuple[float, float, str, float]]]] = []
    for pass_words in (ar_words, en_words):
        if not pass_words:
            continue
        missing = [
            w
            for w in pass_words
            if not any(cs <= 0.5 * (w[0] + w[1]) <= ce for cs, ce in covered)
        ]
        if missing:
            cov = _covered_seconds([(w[0], w[1]) for w in missing])
            uncovered_by_pass.append((cov, missing))

    if not uncovered_by_pass:
        return base_segments, 0

    uncovered_by_pass.sort(key=lambda item: item[0], reverse=True)
    added: list[TranscriptSegment] = []
    running_covered = list(covered)

    for _cov, words in uncovered_by_pass:
        remaining = [
            w
            for w in words
            if not any(cs <= 0.5 * (w[0] + w[1]) <= ce for cs, ce in running_covered)
        ]
        if not remaining:
            continue

        chunk: list[tuple[float, float, str, float]] = [remaining[0]]
        chunks: list[list[tuple[float, float, str, float]]] = []
        for w in remaining[1:]:
            prev = chunk[-1]
            pause = (w[0] - prev[1]) >= _WINDOW_PAUSE_SECONDS
            sentence_end = prev[2].rstrip().endswith((".", "!", "?", "؟"))
            too_long = (w[1] - chunk[0][0]) >= _WINDOW_MAX_SECONDS
            if pause or sentence_end or too_long:
                chunks.append(chunk)
                chunk = [w]
            else:
                chunk.append(w)
        if chunk:
            chunks.append(chunk)

        for group in chunks:
            g_start = group[0][0]
            g_end = max(g_start, group[-1][1])
            g_text = " ".join(w[2] for w in group).strip()
            if not g_text:
                continue
            added.append(
                TranscriptSegment(
                    speaker=default_speaker,
                    start=round(g_start, 3),
                    end=round(g_end, 3),
                    text=g_text,
                    words=[
                        TranscriptWord(start=round(ws, 3), end=round(we, 3), text=wt)
                        for ws, we, wt, _ in group
                    ],
                )
            )
            running_covered.append((max(0.0, g_start - 0.35), g_end + 0.35))

    if not added:
        return base_segments, 0

    combined = sorted([*base_segments, *added], key=lambda seg: seg.start)
    return combined, len(added)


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


def _best_raw_fallback(
    seg: TranscriptSegment,
    ar_text: str,
    ar_conf: float | None,
    en_text: str,
    en_conf: float | None,
) -> str:
    base = seg.text.strip()
    candidates: list[tuple[float, str]] = []
    if ar_text and not _is_known_boilerplate(ar_text):
        candidates.append((ar_conf if ar_conf is not None else 0.65, ar_text))
    if en_text and not _is_known_boilerplate(en_text):
        candidates.append((en_conf if en_conf is not None else 0.65, en_text))
    if base and not _is_known_boilerplate(base):
        return base
    if candidates:
        candidates.sort(key=lambda item: item[0], reverse=True)
        return candidates[0][1]
    return base or ar_text or en_text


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
    diagnostics_out: dict[str, Any] | None = None,
) -> Transcript:
    """Clean WhisperX transcript with DeepSeek: remove hallucinations, fix dialect/code-switching, and fuse AR+EN passes."""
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
    ar_words = _extract_pass_words(ar_pass)
    en_words = _extract_pass_words(en_pass)

    working_segments, recovered_gap_rows = _build_working_segments(
        transcript, ar_words, en_words
    )
    if not working_segments:
        return transcript

    if not settings.is_deepseek_enabled():
        if recovered_gap_rows > 0:
            speakers = sorted({seg.speaker for seg in working_segments})
            return Transcript(speakers=speakers, segments=working_segments)
        return transcript

    selected_langs = list(dict.fromkeys(languages or ["en"]))

    window_meta: list[dict[str, Any]] = []
    items: list[dict[str, Any]] = []
    for idx, seg in enumerate(working_segments):
        ar_text, ar_conf = _window_pass_slice(ar_words, seg.start, seg.end)
        en_text, en_conf = _window_pass_slice(en_words, seg.start, seg.end)
        ar_is_loop = bool(ar_text and _is_repetition_loop(ar_text))
        en_is_loop = bool(en_text and _is_repetition_loop(en_text))
        seg_is_loop = _is_repetition_loop(seg.text)

        # Omit a stuck repetition-loop pass when the other pass (or draft) has real speech.
        if en_is_loop and ((ar_text and not ar_is_loop) or not seg_is_loop):
            en_text = ""
            en_conf = None
        if ar_is_loop and ((en_text and not en_is_loop) or not seg_is_loop):
            ar_text = ""
            ar_conf = None

        item: dict[str, Any] = {
            "i": idx,
            "s": round(seg.start, 2),
            "e": round(seg.end, 2),
            "t": seg.text.strip(),
        }
        if ar_text:
            item["ar"] = ar_text
            if ar_conf is not None:
                item["ar_conf"] = ar_conf
        if en_text:
            item["en"] = en_text
            if en_conf is not None:
                item["en_conf"] = en_conf
        if idx > 0:
            prev_words = working_segments[idx - 1].text.strip().split()
            if prev_words:
                item["prev"] = " ".join(prev_words[-_CONTEXT_WORDS:])
        if idx + 1 < len(working_segments):
            next_words = working_segments[idx + 1].text.strip().split()
            if next_words:
                item["next"] = " ".join(next_words[:_CONTEXT_WORDS])
        items.append(item)
        window_meta.append(
            {
                "ar_text": ar_text,
                "ar_conf": ar_conf,
                "en_text": en_text,
                "en_conf": en_conf,
            }
        )

    chunks = [
        items[i : i + _CHUNK_SIZE] for i in range(0, len(items), _CHUNK_SIZE)
    ]
    semaphore = asyncio.Semaphore(_MAX_CONCURRENCY)
    global_semaphore = _global_deepseek_semaphore()
    updates: dict[int, tuple[str, bool]] = {}

    owns_client = client is None
    http = client or httpx.AsyncClient(
        limits=httpx.Limits(
            max_connections=32,
            max_keepalive_connections=16,
            keepalive_expiry=30.0,
        )
    )
    try:
        async def _run_one(chunk: list[dict[str, Any]]) -> dict[int, tuple[str, bool]]:
            async with semaphore:
                last_exc: Exception | None = None
                for attempt in range(len(_RETRY_DELAYS) + 1):
                    try:
                        async with global_semaphore:
                            return await _refine_chunk(
                                http,
                                chunk,
                                languages=selected_langs,
                                arabic_dialect=arabic_dialect,
                                settings=settings,
                            )
                    except (
                        httpx.HTTPError,
                        json.JSONDecodeError,
                        ValueError,
                        KeyError,
                    ) as exc:
                        last_exc = exc
                        if attempt < len(_RETRY_DELAYS):
                            delay = _RETRY_DELAYS[attempt]
                            if (
                                isinstance(exc, httpx.HTTPStatusError)
                                and exc.response.status_code == 429
                            ):
                                retry_after = exc.response.headers.get("retry-after")
                                try:
                                    if retry_after is not None:
                                        delay = max(delay, min(15.0, float(retry_after)))
                                except ValueError:
                                    pass
                                delay *= random.uniform(1.0, 1.35)
                            await asyncio.sleep(delay)
                            continue
                logger.warning(
                    "DeepSeek transcript cleanup chunk failed after %d attempts; keeping raw WhisperX text: %s",
                    len(_RETRY_DELAYS) + 1,
                    last_exc,
                )
                return {}

        results = await asyncio.gather(*(_run_one(c) for c in chunks))
        for part in results:
            updates.update(part)
    finally:
        if owns_client:
            await http.aclose()

    if not updates:
        if recovered_gap_rows > 0:
            speakers = sorted({seg.speaker for seg in working_segments})
            return Transcript(speakers=speakers, segments=working_segments)
        return transcript

    refined_segments: list[TranscriptSegment] = []
    dropped_rows = 0
    fallback_reasons: Counter[str] = Counter()

    def _append_text(seg: TranscriptSegment, text: str) -> None:
        clean = text.strip()
        if not clean:
            return
        if clean == seg.text.strip():
            refined_segments.append(seg)
            return
        refined_segments.append(
            TranscriptSegment(
                speaker=seg.speaker,
                start=seg.start,
                end=seg.end,
                text=clean,
                words=_realign_segment_words(seg, clean),
            )
        )

    for idx, seg in enumerate(working_segments):
        meta = window_meta[idx]
        ar_text = meta["ar_text"]
        en_text = meta["en_text"]
        raw_fallback = _best_raw_fallback(
            seg, ar_text, meta["ar_conf"], en_text, meta["en_conf"]
        )

        if idx not in updates:
            fallback_reasons["missing"] += 1
            _append_text(seg, raw_fallback)
            continue

        new_text, drop = updates[idx]

        # Guardrail 1: Only allow drop when the raw window is boilerplate, empty,
        # or an ultra-low-confidence single-pass phantom hallucination.
        if drop or not new_text:
            raw_is_boilerplate = _is_known_boilerplate(raw_fallback) and (
                not ar_text or _is_known_boilerplate(ar_text)
            ) and (not en_text or _is_known_boilerplate(en_text))
            ar_conf = meta["ar_conf"]
            en_conf = meta["en_conf"]
            low_conf_single_pass = (
                bool(en_text)
                and not ar_text
                and en_conf is not None
                and en_conf < _LOW_CONFIDENCE_DROP_THRESHOLD
            ) or (
                bool(ar_text)
                and not en_text
                and ar_conf is not None
                and ar_conf < _LOW_CONFIDENCE_DROP_THRESHOLD
            )
            if raw_is_boilerplate or low_conf_single_pass:
                dropped_rows += 1
                continue
            fallback_reasons["dropped_real_speech"] += 1
            _append_text(seg, raw_fallback)
            continue

        new_wc = len(new_text.split())
        raw_wc = len(raw_fallback.split())
        duration = max(0.35, seg.end - seg.start)

        # Guardrail 2: Reject impossible speaking rates (> 7 words/sec on long outputs).
        if (
            new_wc > 8
            and (new_wc / duration) > _MAX_WORDS_PER_SECOND
            and (raw_wc / duration) < (new_wc / duration) * 0.85
        ):
            fallback_reasons["speaking_rate"] += 1
            _append_text(seg, raw_fallback)
            continue

        # Guardrail 3: Reject hallucinated expansions far longer than any pass heard here.
        max_in = max(raw_wc, len(ar_text.split()), len(en_text.split()), 1)
        if new_wc > max(int(max_in * 1.8) + 4, 12):
            fallback_reasons["expansion"] += 1
            _append_text(seg, raw_fallback)
            continue

        # Guardrail 4: Reject accidental repetition of a neighbouring row when raw passes differ.
        if new_wc >= 4:
            new_tokens = _normalized_tokens(new_text)
            neighbour_texts: list[str] = []
            if refined_segments:
                neighbour_texts.append(refined_segments[-1].text)
            if idx + 1 < len(working_segments):
                neighbour_texts.append(working_segments[idx + 1].text)
            raw_sources = [t for t in (raw_fallback, ar_text, en_text) if t]
            repeated_neighbour = False
            for n_text in neighbour_texts:
                n_tokens = _normalized_tokens(n_text)
                if len(n_tokens) < 4:
                    continue
                if _multiset_containment(new_tokens, n_tokens) >= 0.70:
                    raw_also_repeats = any(
                        _multiset_containment(_normalized_tokens(src), n_tokens) >= 0.55
                        for src in raw_sources
                    )
                    if not raw_also_repeats:
                        repeated_neighbour = True
                        break
            if repeated_neighbour:
                fallback_reasons["neighbour_repeat"] += 1
                _append_text(seg, raw_fallback)
                continue

        _append_text(seg, new_text)

    input_covered = _covered_seconds([(s.start, s.end) for s in working_segments])
    output_covered = _covered_seconds([(s.start, s.end) for s in refined_segments])
    fallback_total = sum(fallback_reasons.values())
    diag = {
        "input_rows": len(working_segments),
        "input_covered_seconds": input_covered,
        "recovered_gap_rows": recovered_gap_rows,
        "output_rows": len(refined_segments),
        "output_covered_seconds": output_covered,
        "dropped_rows": dropped_rows,
        "fallback_rows": fallback_total,
        "fallback_reasons": dict(fallback_reasons),
    }
    if diagnostics_out is not None:
        diagnostics_out.update(diag)
    logger.info(
        "transcript_refinement input_rows=%d input_covered_s=%.2f recovered_gap_rows=%d "
        "output_rows=%d output_covered_s=%.2f dropped_rows=%d fallback_rows=%d reasons=%s",
        diag["input_rows"],
        diag["input_covered_seconds"],
        diag["recovered_gap_rows"],
        diag["output_rows"],
        diag["output_covered_seconds"],
        diag["dropped_rows"],
        diag["fallback_rows"],
        diag["fallback_reasons"],
    )

    speakers = sorted({seg.speaker for seg in refined_segments})
    return Transcript(speakers=speakers, segments=refined_segments)
