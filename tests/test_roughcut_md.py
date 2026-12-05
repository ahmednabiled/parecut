from app.demo_data import demo_transcript
from app.renderers import render_rough_cut_md
from parecut_engine.schemas import (
    RoughCutMeta,
    Transcript,
    TranscriptSegment,
    TranscriptWord,
)


def _meta(duration: float = 24.72) -> RoughCutMeta:
    return RoughCutMeta(
        source_filename="A001_C014_interview.mov",
        duration_seconds=duration,
        fps="25",
        sample_rate=48000,
        estimated_duration_seconds=duration,
    )


def _render():
    transcript = demo_transcript(24.72)
    return render_rough_cut_md(_meta(), transcript)


def test_rough_cut_is_detailed_transcription_only():
    output = _render()
    assert "# PARECUT DETAILED TRANSCRIPTION" in output
    assert "## Source Media" in output
    assert "## Detailed Transcription" in output
    assert "A001_C014_interview.mov" in output

    for removed_marker in [
        "KEEP",
        "REMOVE",
        "FEEDER_PROMPT",
        "FALSE_START",
        "SILENCE",
        "mediaPool.AppendToTimeline",
    ]:
        assert removed_marker not in output


def test_rough_cut_has_accurate_timestamps_and_segments():
    transcript = demo_transcript(24.72)
    output = render_rough_cut_md(_meta(), transcript)

    assert "00:00:02:13" in output  # 2.5 s @ 25 fps, half-up frame rounding
    assert "00:00:02.500" in output
    assert "`2.500`" in output
    assert "`63`" in output

    for segment in transcript.segments:
        assert segment.speaker in output
        assert segment.text in output


def test_rough_cut_handles_empty_transcript():
    output = render_rough_cut_md(_meta(0.0), Transcript(speakers=[], segments=[]))
    assert "# PARECUT DETAILED TRANSCRIPTION" in output
    assert "_No speech segments detected._" in output


def test_rough_cut_includes_word_level_arabic_timestamps():
    transcript = Transcript(
        speakers=["SPEAKER_01"],
        segments=[
            TranscriptSegment(
                speaker="SPEAKER_01",
                start=1.0,
                end=2.6,
                text="أهلاً بكم",
                words=[
                    TranscriptWord(start=1.0, end=1.4, text="أهلاً"),
                    TranscriptWord(start=1.6, end=2.6, text="بكم"),
                ],
            )
        ],
    )
    output = render_rough_cut_md(_meta(5.0), transcript)
    assert "- **Words:** `2`" in output
    assert "## Word-Level Transcription" in output
    assert "| 1 | `00:00:01.000` | `00:00:01.400` | `00:00:01:00` | `00:00:01:10` | `1.000` | `1.400` | `25` | `35` | `SPEAKER_01` | أهلاً |" in output
    assert "| 2 | `00:00:01.600` | `00:00:02.600` | `00:00:01:15` | `00:00:02:15` | `1.600` | `2.600` | `40` | `65` | `SPEAKER_01` | بكم |" in output
    assert "## Detailed Transcription" in output
