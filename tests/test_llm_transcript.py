import asyncio
import json

import httpx

from app.config import Settings
from app.services.llm_transcript import (
    compute_uncovered_speech_warnings,
    refine_transcript_with_deepseek,
)
from parecut_engine.schemas import Transcript, TranscriptSegment, TranscriptWord


def _sample_transcript() -> Transcript:
    return Transcript(
        speakers=["SPEAKER_01"],
        segments=[
            TranscriptSegment(
                speaker="SPEAKER_01",
                start=0.5,
                end=3.2,
                text="النهارده هنجرب الأوديو إنهانسمنت",
                words=[
                    TranscriptWord(start=0.5, end=1.1, text="النهارده"),
                    TranscriptWord(start=1.2, end=1.8, text="هنجرب"),
                    TranscriptWord(start=1.9, end=2.5, text="الأوديو"),
                    TranscriptWord(start=2.6, end=3.2, text="إنهانسمنت"),
                ],
            ),
            TranscriptSegment(
                speaker="SPEAKER_01",
                start=4.0,
                end=5.5,
                text="اشتركوا في القناة",
                words=[
                    TranscriptWord(start=4.0, end=4.5, text="اشتركوا"),
                    TranscriptWord(start=4.6, end=4.9, text="في"),
                    TranscriptWord(start=5.0, end=5.5, text="القناة"),
                ],
            ),
        ],
    )


async def test_deepseek_dual_pass_merge_and_hallucination_removal():
    captured_payload: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url == httpx.URL("https://api.deepseek.com/v1/chat/completions")
        assert request.headers["authorization"] == "Bearer sk-deepseek-test"
        body = json.loads(request.content.decode("utf-8"))
        captured_payload.update(json.loads(body["messages"][1]["content"]))
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "segments": [
                                        {
                                            "i": 0,
                                            "t": "النهارده هنجرب audio enhancement",
                                            "drop": False,
                                        },
                                        {
                                            "i": 1,
                                            "t": "",
                                            "drop": True,
                                        },
                                    ]
                                },
                                ensure_ascii=False,
                            )
                        }
                    }
                ]
            },
        )

    settings = Settings(
        _env_file=None,
        deepseek_api_key="sk-deepseek-test",
        deepseek_model="deepseek-chat",
    )
    language_passes = {
        "ar": [{"start": 0.5, "end": 3.2, "text": "النهارده هنجرب الأوديو إنهانسمنت"}],
        "en": [{"start": 1.8, "end": 3.2, "text": "audio enhancement"}],
    }

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        refined = await refine_transcript_with_deepseek(
            _sample_transcript(),
            languages=["ar", "en"],
            arabic_dialect="egyptian",
            settings=settings,
            language_passes=language_passes,
            client=client,
        )

    assert captured_payload["languages"] == ["ar", "en"]
    assert captured_payload["arabic_dialect"] == "egyptian"
    assert captured_payload["segments"][0]["ar"] == "النهارده هنجرب الأوديو إنهانسمنت"
    assert captured_payload["segments"][0]["en"] == "audio enhancement"

    # Hallucinated second segment dropped; first segment fused with exact original timestamps
    assert len(refined.segments) == 1
    seg = refined.segments[0]
    assert seg.text == "النهارده هنجرب audio enhancement"
    assert seg.start == 0.5
    assert seg.end == 3.2
    assert [w.text for w in seg.words] == ["النهارده", "هنجرب", "audio", "enhancement"]
    assert [w.start for w in seg.words] == [0.5, 1.2, 1.9, 2.6]


async def test_deepseek_falls_back_cleanly_on_api_error():
    def failing_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"error": "upstream error"})

    settings = Settings(
        _env_file=None,
        deepseek_api_key="sk-deepseek-test",
    )
    original = _sample_transcript()
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(failing_handler)
    ) as client:
        result = await refine_transcript_with_deepseek(
            original,
            languages=["ar"],
            arabic_dialect="egyptian",
            settings=settings,
            client=client,
        )

    assert result == original


async def test_long_pass_segment_across_five_rows_sends_only_window_words():
    """Cause 3 regression: one 35-word segment spanning 5 rows must only send each row its own words."""
    captured_payload: dict = {}

    words_35 = [f"word{i}" for i in range(1, 36)]
    pass_words = [
        [round(i * 1.0, 2), round(i * 1.0 + 0.8, 2), tok]
        for i, tok in enumerate(words_35)
    ]
    rows = []
    for row_idx in range(5):
        slice_words = pass_words[row_idx * 7 : (row_idx + 1) * 7]
        rows.append(
            TranscriptSegment(
                speaker="SPEAKER_01",
                start=slice_words[0][0],
                end=slice_words[-1][1],
                text=" ".join(w[2] for w in slice_words),
                words=[
                    TranscriptWord(start=w[0], end=w[1], text=w[2])
                    for w in slice_words
                ],
            )
        )
    transcript = Transcript(speakers=["SPEAKER_01"], segments=rows)

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        captured_payload.update(json.loads(body["messages"][1]["content"]))
        segs = [
            {"i": seg["i"], "t": seg["en"], "drop": False}
            for seg in captured_payload["segments"]
        ]
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": json.dumps({"segments": segs})}}]},
        )

    settings = Settings(_env_file=None, deepseek_api_key="sk-test")
    # Test BOTH new word-timed pass format and legacy segment-only pass format
    for language_passes in (
        {
            "en": [
                {
                    "start": 0.0,
                    "end": 34.8,
                    "text": " ".join(words_35),
                    "confidence": 0.88,
                    "words": pass_words,
                }
            ]
        },
        {
            "en": [
                {
                    "start": 0.0,
                    "end": 34.8,
                    "text": " ".join(words_35),
                }
            ]
        },
    ):
        captured_payload.clear()
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            refined = await refine_transcript_with_deepseek(
                transcript,
                languages=["ar", "en"],
                arabic_dialect="egyptian",
                settings=settings,
                language_passes=language_passes,
                client=client,
            )

        assert len(captured_payload["segments"]) == 5
        for row_item in captured_payload["segments"]:
            en_tokens = row_item["en"].split()
            assert len(en_tokens) <= 10, f"Row received too many words: {len(en_tokens)}"
        # No two rows should have identical text
        texts = [seg.text for seg in refined.segments]
        assert len(set(texts)) == 5


async def test_llm_dropping_real_speech_falls_back_to_raw_while_boilerplate_drops():
    transcript = Transcript(
        speakers=["SPEAKER_01"],
        segments=[
            TranscriptSegment(
                speaker="SPEAKER_01",
                start=0.5,
                end=4.0,
                text="We need clear audio without background hiss.",
            ),
            TranscriptSegment(
                speaker="SPEAKER_01",
                start=4.5,
                end=6.0,
                text="اشتركوا في القناة",
            ),
        ],
    )

    def handler(_request: httpx.Request) -> httpx.Response:
        # LLM erroneously tries to drop BOTH rows
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "segments": [
                                        {"i": 0, "t": "", "drop": True},
                                        {"i": 1, "t": "", "drop": True},
                                    ]
                                }
                            )
                        }
                    }
                ]
            },
        )

    settings = Settings(_env_file=None, deepseek_api_key="sk-test")
    diag: dict = {}
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        refined = await refine_transcript_with_deepseek(
            transcript,
            languages=["ar", "en"],
            arabic_dialect="egyptian",
            settings=settings,
            client=client,
            diagnostics_out=diag,
        )

    assert len(refined.segments) == 1
    assert refined.segments[0].text == "We need clear audio without background hiss."
    assert diag["dropped_rows"] == 1
    assert diag["fallback_reasons"]["dropped_real_speech"] == 1


async def test_llm_guardrails_reject_neighbour_repeat_impossible_rate_and_missing_row():
    transcript = Transcript(
        speakers=["SPEAKER_01"],
        segments=[
            TranscriptSegment(
                speaker="SPEAKER_01",
                start=0.0,
                end=4.0,
                text="First sentence about project timelines and goals.",
            ),
            TranscriptSegment(
                speaker="SPEAKER_01",
                start=4.5,
                end=8.5,
                text="Second sentence discussing budget and hardware.",
            ),
            TranscriptSegment(
                speaker="SPEAKER_01",
                start=9.0,
                end=11.0,
                text="Third short sentence here.",
            ),
            TranscriptSegment(
                speaker="SPEAKER_01",
                start=11.5,
                end=14.0,
                text="Fourth sentence left out by model.",
            ),
        ],
    )

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "segments": [
                                        {
                                            "i": 0,
                                            "t": "First sentence about project timelines and goals.",
                                            "drop": False,
                                        },
                                        # Repeats neighbour row 0 instead of row 1
                                        {
                                            "i": 1,
                                            "t": "First sentence about project timelines and goals.",
                                            "drop": False,
                                        },
                                        # Impossible speaking rate: 25 words in 2.0s (12.5 wps)
                                        {
                                            "i": 2,
                                            "t": " ".join(f"extra{i}" for i in range(25)),
                                            "drop": False,
                                        },
                                        # Row 3 intentionally omitted
                                    ]
                                }
                            )
                        }
                    }
                ]
            },
        )

    settings = Settings(_env_file=None, deepseek_api_key="sk-test")
    diag: dict = {}
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        refined = await refine_transcript_with_deepseek(
            transcript,
            languages=["ar", "en"],
            arabic_dialect="egyptian",
            settings=settings,
            client=client,
            diagnostics_out=diag,
        )

    assert [seg.text for seg in refined.segments] == [
        "First sentence about project timelines and goals.",
        "Second sentence discussing budget and hardware.",
        "Third short sentence here.",
        "Fourth sentence left out by model.",
    ]
    assert diag["fallback_reasons"]["neighbour_repeat"] == 1
    assert diag["fallback_reasons"]["speaking_rate"] == 1
    assert diag["fallback_reasons"]["missing"] == 1


async def test_uncovered_pass_region_is_recovered_and_sent_to_llm():
    """Cause 2 regression: if transcript.segments missed a region present in language_passes, recover it."""
    transcript = Transcript(
        speakers=["SPEAKER_01"],
        segments=[
            TranscriptSegment(
                speaker="SPEAKER_01",
                start=0.0,
                end=3.0,
                text="أهلا بكم جميعا",
            ),
        ],
    )
    language_passes = {
        "ar": [{"start": 0.0, "end": 3.0, "text": "أهلا بكم جميعا"}],
        "en": [
            {
                "start": 4.0,
                "end": 9.0,
                "text": "This English part was missed before",
                "confidence": 0.85,
                "words": [
                    [4.0, 4.7, "This"],
                    [4.8, 5.6, "English"],
                    [5.7, 6.4, "part"],
                    [6.5, 7.2, "was"],
                    [7.3, 8.1, "missed"],
                    [8.2, 9.0, "before"],
                ],
            }
        ],
    }

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        payload = json.loads(body["messages"][1]["content"])
        assert len(payload["segments"]) == 2
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "segments": [
                                        {"i": 0, "t": "أهلاً بكم جميعاً", "drop": False},
                                        {
                                            "i": 1,
                                            "t": "This English part was missed before.",
                                            "drop": False,
                                        },
                                    ]
                                },
                                ensure_ascii=False,
                            )
                        }
                    }
                ]
            },
        )

    settings = Settings(_env_file=None, deepseek_api_key="sk-test")
    diag: dict = {}
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        refined = await refine_transcript_with_deepseek(
            transcript,
            languages=["ar", "en"],
            arabic_dialect="egyptian",
            settings=settings,
            language_passes=language_passes,
            client=client,
            diagnostics_out=diag,
        )

    assert diag["recovered_gap_rows"] == 1
    assert len(refined.segments) == 2
    assert "This English part was missed before." in refined.segments[1].text


async def test_mid_sentence_code_switching_keeps_both_parts_in_order():
    transcript = Transcript(
        speakers=["SPEAKER_01"],
        segments=[
            TranscriptSegment(
                speaker="SPEAKER_01",
                start=1.0,
                end=5.0,
                text="احنا هنشغل الكلاود بايبلاين دلوقتي",
            )
        ],
    )
    language_passes = {
        "ar": [{"start": 1.0, "end": 5.0, "text": "احنا هنشغل الكلاود بايبلاين دلوقتي"}],
        "en": [{"start": 2.4, "end": 4.0, "text": "cloud pipeline"}],
    }

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "segments": [
                                        {
                                            "i": 0,
                                            "t": "إحنا هنشغل الـ cloud pipeline دلوقتي",
                                            "drop": False,
                                        }
                                    ]
                                },
                                ensure_ascii=False,
                            )
                        }
                    }
                ]
            },
        )

    settings = Settings(_env_file=None, deepseek_api_key="sk-test")
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        refined = await refine_transcript_with_deepseek(
            transcript,
            languages=["ar", "en"],
            arabic_dialect="egyptian",
            settings=settings,
            language_passes=language_passes,
            client=client,
        )

    assert len(refined.segments) == 1
    assert refined.segments[0].text == "إحنا هنشغل الـ cloud pipeline دلوقتي"


def test_compute_uncovered_speech_warnings_reports_gaps_over_one_second():
    transcript = Transcript(
        speakers=["SPEAKER_01"],
        segments=[
            TranscriptSegment(speaker="SPEAKER_01", start=0.0, end=5.0, text="Opening."),
            TranscriptSegment(speaker="SPEAKER_01", start=20.0, end=25.0, text="Closing."),
        ],
    )
    warnings = compute_uncovered_speech_warnings(
        [[0.0, 5.0], [8.0, 15.0], [20.0, 25.0]],
        transcript,
    )
    assert len(warnings) == 1
    assert warnings[0]["code"] == "uncovered_speech"
    assert warnings[0]["uncovered_seconds"] == 7.0
    assert warnings[0]["ranges"] == [{"start": 8.0, "end": 15.0}]

    # Covered speech produces no warning
    assert (
        compute_uncovered_speech_warnings([[0.0, 5.0], [20.0, 25.0]], transcript)
        == []
    )


async def test_repetition_loop_in_opposing_pass_is_omitted_before_llm():
    captured_payload: dict = {}
    transcript = Transcript(
        speakers=["SPEAKER_01"],
        segments=[
            TranscriptSegment(
                speaker="SPEAKER_01",
                start=1.0,
                end=7.0,
                text="إحنا بنتكلم عن التعديل الصوتي في الفيديو",
            )
        ],
    )
    language_passes = {
        "ar": [
            {
                "start": 1.0,
                "end": 7.0,
                "text": "إحنا بنتكلم عن التعديل الصوتي في الفيديو",
                "confidence": 0.9,
            }
        ],
        "en": [
            {
                "start": 1.0,
                "end": 7.0,
                "text": " ".join(["and I'm talking about it"] * 6),
                "confidence": 0.4,
            }
        ],
    }

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        captured_payload.update(json.loads(body["messages"][1]["content"]))
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "segments": [
                                        {
                                            "i": 0,
                                            "t": "إحنا بنتكلم عن التعديل الصوتي في الفيديو",
                                            "drop": False,
                                        }
                                    ]
                                },
                                ensure_ascii=False,
                            )
                        }
                    }
                ]
            },
        )

    settings = Settings(_env_file=None, deepseek_api_key="sk-test")
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        refined = await refine_transcript_with_deepseek(
            transcript,
            languages=["ar", "en"],
            arabic_dialect="egyptian",
            settings=settings,
            language_passes=language_passes,
            client=client,
        )

    assert "en" not in captured_payload["segments"][0]
    assert captured_payload["segments"][0]["ar"] == "إحنا بنتكلم عن التعديل الصوتي في الفيديو"
    assert len(refined.segments) == 1


async def test_low_confidence_phantom_and_expanded_boilerplate_are_dropped():
    transcript = Transcript(
        speakers=["SPEAKER_01"],
        segments=[
            TranscriptSegment(
                speaker="SPEAKER_01",
                start=0.0,
                end=2.0,
                text="We'll be right back.",
            ),
            TranscriptSegment(
                speaker="SPEAKER_01",
                start=3.0,
                end=5.0,
                text="Random phantom line.",
            ),
            TranscriptSegment(
                speaker="SPEAKER_01",
                start=6.0,
                end=9.0,
                text="Real spoken sentence stays intact.",
            ),
        ],
    )
    language_passes = {
        "en": [
            {"start": 0.0, "end": 2.0, "text": "We'll be right back.", "confidence": 0.8},
            {"start": 3.0, "end": 5.0, "text": "Random phantom line.", "confidence": 0.18},
            {"start": 6.0, "end": 9.0, "text": "Real spoken sentence stays intact.", "confidence": 0.88},
        ]
    }

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "segments": [
                                        {"i": 0, "t": "", "drop": True},
                                        {"i": 1, "t": "", "drop": True},
                                        {"i": 2, "t": "", "drop": True},
                                    ]
                                }
                            )
                        }
                    }
                ]
            },
        )

    settings = Settings(_env_file=None, deepseek_api_key="sk-test")
    diag: dict = {}
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        refined = await refine_transcript_with_deepseek(
            transcript,
            languages=["ar", "en"],
            arabic_dialect="egyptian",
            settings=settings,
            language_passes=language_passes,
            client=client,
            diagnostics_out=diag,
        )

    assert [seg.text for seg in refined.segments] == ["Real spoken sentence stays intact."]
    assert diag["dropped_rows"] == 2
    assert diag["fallback_reasons"]["dropped_real_speech"] == 1


async def test_deepseek_retries_transient_error_and_recovers(monkeypatch):
    attempts = 0
    orig_sleep = asyncio.sleep

    async def fast_sleep(_delay: float) -> None:
        await orig_sleep(0)

    monkeypatch.setattr("app.services.llm_transcript.asyncio.sleep", fast_sleep)

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(503, json={"error": "temporary outage"})
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "segments": [
                                        {
                                            "i": 0,
                                            "t": "النهارده هنجرب audio enhancement",
                                            "drop": False,
                                        },
                                        {"i": 1, "t": "", "drop": True},
                                    ]
                                },
                                ensure_ascii=False,
                            )
                        }
                    }
                ]
            },
        )

    settings = Settings(_env_file=None, deepseek_api_key="sk-test")
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        refined = await refine_transcript_with_deepseek(
            _sample_transcript(),
            languages=["ar", "en"],
            arabic_dialect="egyptian",
            settings=settings,
            client=client,
        )

    assert attempts == 2
    assert len(refined.segments) == 1
    assert refined.segments[0].text == "النهارده هنجرب audio enhancement"
