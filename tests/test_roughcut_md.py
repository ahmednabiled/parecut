from app.demo_data import demo_transcript
from app.renderers import render_rough_cut_md
from app.schemas import TranscriptCueEdit
from app.services.roughcut import apply_transcript_edits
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


def test_apply_transcript_edits_updates_sub_cue_and_preserves_surrounding_words():
    transcript = Transcript(
        speakers=["SPEAKER_01"],
        segments=[
            TranscriptSegment(
                speaker="SPEAKER_01",
                start=0.0,
                end=4.0,
                text="one two three four five six seven eight",
                words=[
                    TranscriptWord(start=0.0, end=0.4, text="one"),
                    TranscriptWord(start=0.5, end=0.9, text="two"),
                    TranscriptWord(start=1.0, end=1.4, text="three"),
                    TranscriptWord(start=1.5, end=1.9, text="four"),
                    TranscriptWord(start=2.0, end=2.4, text="five"),
                    TranscriptWord(start=2.5, end=2.9, text="six"),
                    TranscriptWord(start=3.0, end=3.4, text="seven"),
                    TranscriptWord(start=3.5, end=4.0, text="eight"),
                ],
            )
        ],
    )

    updated = apply_transcript_edits(
        transcript,
        [TranscriptCueEdit(start=1.0, end=2.4, text="THREE modified FIVE")],
    )

    assert len(updated.segments) == 1
    seg = updated.segments[0]
    assert seg.text == "one two THREE modified FIVE six seven eight"
    assert [w.text for w in seg.words] == [
        "one",
        "two",
        "THREE",
        "modified",
        "FIVE",
        "six",
        "seven",
        "eight",
    ]
    assert seg.words[0].start == 0.0 and seg.words[0].end == 0.4
    assert seg.words[1].start == 0.5 and seg.words[1].end == 0.9
    assert seg.words[2].start == 1.0 and seg.words[2].end == 1.4
    assert seg.words[3].start == 1.5 and seg.words[3].end == 1.9
    assert seg.words[4].start == 2.0 and seg.words[4].end == 2.4
    assert seg.words[5].start == 2.5 and seg.words[5].end == 2.9
    assert seg.words[7].start == 3.5 and seg.words[7].end == 4.0
