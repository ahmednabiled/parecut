from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.config import Settings
from app.models import Job, JobArtifact
from app.renderers import build_cut_plan, render_rough_cut_md, render_transcript
from app.schemas import TranscriptCueEdit
from app.storage import ObjectStorage
from parecut_engine.schemas import (
    RoughCutMeta,
    SpeakerRole,
    Transcript,
    TranscriptSegment,
    TranscriptWord,
)

_MIME = {
    "wav": "audio/wav",
    "md": "text/markdown",
    "srt": "application/x-subrip",
    "vtt": "text/vtt",
    "json": "application/json",
}


async def _write_artifact(
    session: AsyncSession,
    storage: ObjectStorage,
    job: Job,
    *,
    kind: str,
    label: str,
    fmt: str,
    key: str,
    content: str,
) -> JobArtifact:
    data = content.encode("utf-8")
    await storage.put(key, data, _MIME.get(fmt, "application/octet-stream"))
    artifact = JobArtifact(
        job_id=job.id,
        kind=kind,
        label=label,
        format=fmt,
        r2_key=key,
        size_bytes=len(data),
    )
    session.add(artifact)
    await session.flush()
    return artifact


async def _delete_kinds(
    session: AsyncSession,
    storage: ObjectStorage,
    job_id: str,
    kinds: set[str],
) -> None:
    rows = (
        await session.exec(
            select(JobArtifact).where(
                JobArtifact.job_id == job_id, JobArtifact.kind.in_(kinds)
            )
        )
    ).all()
    for row in rows:
        await storage.delete(row.r2_key)
        await session.delete(row)
    await session.flush()


async def write_before_artifacts(
    session: AsyncSession,
    storage: ObjectStorage,
    job: Job,
    transcript: Transcript,
    settings: Settings,
) -> None:
    root = f"jobs/{job.id}"
    entries = [
        ("json", "transcript_raw.json"),
        ("md", "transcript_before.md"),
        ("srt", "transcript_before.srt"),
        ("vtt", "transcript_before.vtt"),
    ]
    for fmt, filename in entries:
        content = render_transcript(
            transcript,
            [],
            {},
            job.fps,
            variant="before",
            fmt=fmt,
        )
        await _write_artifact(
            session,
            storage,
            job,
            kind="transcript_before",
            label="Demo — Transcript (Before Cut)",
            fmt=fmt,
            key=f"{root}/{filename}",
            content=content,
        )


async def write_cut_outputs(
    session: AsyncSession,
    storage: ObjectStorage,
    job: Job,
    transcript: Transcript,
    roles: dict[str, SpeakerRole],
    settings: Settings,
    *,
    demo: bool = False,
) -> None:
    root = f"jobs/{job.id}"
    after_label = (
        "Demo — Transcript (After Cut)" if demo else "Transcript (After Cut)"
    )
    rough_label = "Demo — ROUGH-CUT.md" if demo else "ROUGH-CUT.md"
    plan = build_cut_plan(transcript, roles)
    kept_duration = sum(
        range_.end - range_.start for range_ in plan if range_.action == "keep"
    )
    transcript_end = max((segment.end for segment in transcript.segments), default=0.0)
    meta = RoughCutMeta(
        source_filename=job.source_filename,
        duration_seconds=job.duration_seconds or transcript_end,
        fps=job.fps,
        sample_rate=job.sample_rate,
        estimated_duration_seconds=kept_duration,
    )

    for fmt in ("md", "srt", "vtt", "json"):
        content = render_transcript(
            transcript,
            plan,
            roles,
            job.fps,
            variant="after",
            fmt=fmt,
        )
        await _write_artifact(
            session,
            storage,
            job,
            kind="transcript_after",
            label=after_label,
            fmt=fmt,
            key=f"{root}/transcript_after.{fmt}",
            content=content,
        )

    await _write_artifact(
        session,
        storage,
        job,
        kind="rough_cut_md",
        label=rough_label,
        fmt="md",
        key=f"{root}/ROUGH-CUT.md",
        content=render_rough_cut_md(meta, transcript),
    )


async def regenerate_cut_outputs(
    session: AsyncSession,
    storage: ObjectStorage,
    job: Job,
    roles: dict[str, SpeakerRole],
    settings: Settings,
) -> None:
    canonical = (
        await session.exec(
            select(JobArtifact).where(
                JobArtifact.job_id == job.id,
                JobArtifact.kind == "transcript_before",
                JobArtifact.format == "json",
            )
        )
    ).first()
    if canonical is None:
        raise ValueError("canonical transcript is missing")

    raw = await storage.get(canonical.r2_key)
    transcript = Transcript.model_validate_json(raw)
    demo = canonical.label.startswith("Demo — ")

    await _delete_kinds(session, storage, job.id, {"transcript_after", "rough_cut_md"})
    await write_cut_outputs(
        session, storage, job, transcript, roles, settings, demo=demo
    )


def _realign_tokens(
    span_start: float,
    span_end: float,
    existing: list[TranscriptWord],
    tokens: list[str],
) -> list[TranscriptWord]:
    if not tokens:
        return []
    if len(existing) == len(tokens):
        return [
            TranscriptWord(start=word.start, end=word.end, text=token)
            for word, token in zip(existing, tokens)
        ]

    duration = max(0.02, span_end - span_start)
    weights = [max(1, len(token)) for token in tokens]
    total_weight = float(sum(weights))

    rebuilt: list[TranscriptWord] = []
    cursor = span_start
    for index, (token, weight) in enumerate(zip(tokens, weights)):
        if index == len(tokens) - 1:
            word_end = max(cursor, span_end)
        else:
            word_end = round(cursor + duration * (weight / total_weight), 3)
        rebuilt.append(
            TranscriptWord(
                start=round(cursor, 3),
                end=round(max(cursor, word_end), 3),
                text=token,
            )
        )
        cursor = word_end
    return rebuilt


def apply_transcript_edits(
    transcript: Transcript, edits: list[TranscriptCueEdit]
) -> Transcript:
    segments = [seg.model_copy(deep=True) for seg in transcript.segments]

    for edit in edits:
        start = float(edit.start)
        end = max(start, float(edit.end))
        tokens = [token for token in edit.text.split() if token]
        clean_text = " ".join(tokens)

        overlapping_indices = [
            idx
            for idx, seg in enumerate(segments)
            if seg.end >= (start - 0.03) and seg.start <= (end + 0.03)
        ]
        if not overlapping_indices:
            continue

        # Apply the edit to the segment that owns this cue window (or first if multiple).
        # If multiple segments overlap, update each segment's matching word slice cleanly.
        single_overlap = len(overlapping_indices) == 1
        emitted_tokens = False
        for seg_idx in overlapping_indices:
            seg = segments[seg_idx]
            if seg.words:
                before: list[TranscriptWord] = []
                inside: list[TranscriptWord] = []
                after: list[TranscriptWord] = []
                for word in seg.words:
                    mid = 0.5 * (word.start + word.end)
                    if mid < start - 0.02:
                        before.append(word)
                    elif mid > end + 0.02:
                        after.append(word)
                    else:
                        inside.append(word)
                if not inside and single_overlap:
                    inside = list(seg.words)
                    before = []
                    after = []
                if not inside:
                    continue

                span_start = inside[0].start
                span_end = inside[-1].end
                replacement = (
                    _realign_tokens(span_start, span_end, inside, tokens)
                    if not emitted_tokens
                    else []
                )
                emitted_tokens = True
                seg.words = [*before, *replacement, *after]
                seg.text = " ".join(word.text for word in seg.words).strip()
            else:
                if not emitted_tokens:
                    seg.text = clean_text
                    emitted_tokens = True
                else:
                    seg.text = ""

    kept: list[TranscriptSegment] = [
        seg for seg in segments if seg.text.strip()
    ]
    speakers = sorted({seg.speaker for seg in kept})
    return Transcript(speakers=speakers, segments=kept)


async def save_edited_transcript(
    session: AsyncSession,
    storage: ObjectStorage,
    job: Job,
    edits: list[TranscriptCueEdit],
    settings: Settings,
) -> Transcript:
    artifacts = list(
        (
            await session.exec(
                select(JobArtifact).where(JobArtifact.job_id == job.id)
            )
        ).all()
    )
    canonical = next(
        (
            artifact
            for artifact in artifacts
            if artifact.kind == "transcript_before" and artifact.format == "json"
        ),
        None,
    )
    if canonical is None:
        raise ValueError("canonical transcript is missing")

    raw = await storage.get(canonical.r2_key)
    transcript = Transcript.model_validate_json(raw)
    updated = apply_transcript_edits(transcript, edits)

    roles: dict[str, SpeakerRole] = {
        str(speaker): (
            role if role in ("presenter", "feeder", "cohost") else "presenter"
        )
        for speaker, role in (job.speaker_roles or {}).items()
    }
    for speaker in updated.speakers:
        roles.setdefault(speaker, "presenter")

    plan = build_cut_plan(updated, roles) if updated.segments else []
    kept_duration = sum(
        range_.end - range_.start for range_ in plan if range_.action == "keep"
    )
    transcript_end = max(
        (segment.end for segment in updated.segments), default=0.0
    )
    meta = RoughCutMeta(
        source_filename=job.source_filename,
        duration_seconds=job.duration_seconds or transcript_end,
        fps=job.fps,
        sample_rate=job.sample_rate,
        estimated_duration_seconds=kept_duration,
    )

    has_rough_cut = False
    for artifact in artifacts:
        content: str | None = None
        if artifact.kind == "transcript_before" and artifact.format in _MIME:
            content = render_transcript(
                updated, [], {}, job.fps, variant="before", fmt=artifact.format
            )
        elif artifact.kind == "transcript_after" and artifact.format in _MIME:
            content = render_transcript(
                updated, plan, roles, job.fps, variant="after", fmt=artifact.format
            )
        elif artifact.kind == "rough_cut_md":
            content = render_rough_cut_md(meta, updated)
            has_rough_cut = True

        if content is None:
            continue
        encoded = content.encode("utf-8")
        await storage.put(
            artifact.r2_key,
            encoded,
            _MIME.get(artifact.format, "application/octet-stream"),
        )
        artifact.size_bytes = len(encoded)
        session.add(artifact)

    if not has_rough_cut:
        demo = canonical.label.startswith("Demo — ")
        await _write_artifact(
            session,
            storage,
            job,
            kind="rough_cut_md",
            label="Demo — ROUGH-CUT.md" if demo else "ROUGH-CUT.md",
            fmt="md",
            key=f"jobs/{job.id}/ROUGH-CUT.md",
            content=render_rough_cut_md(meta, updated),
        )

    await session.flush()
    return updated
