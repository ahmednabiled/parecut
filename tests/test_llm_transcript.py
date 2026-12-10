import json

import httpx

from app.config import Settings
from app.services.llm_transcript import refine_transcript_with_deepseek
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
