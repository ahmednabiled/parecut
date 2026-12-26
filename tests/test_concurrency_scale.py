import asyncio
import json
from contextlib import asynccontextmanager
from decimal import Decimal
from pathlib import Path

import httpx
import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker
from sqlmodel.ext.asyncio.session import AsyncSession

from app.config import Settings
from app.db import create_db_and_tables, create_engine
from app.events import InMemoryEventBroker
from app.models import Job, JobArtifact, User, UserProfile
from app.services import llm_transcript, runpod as runpod_module
from app.services.credits import add_ledger_entry
from app.services.runpod import RunpodPipelineRunner
from app.storage import LocalObjectStorage
from parecut_engine.schemas import PipelineConfig, Transcript, TranscriptSegment


class _CountingSessionMaker:
    """Wraps async_sessionmaker to track live open DB sessions at any moment."""

    def __init__(self, inner: async_sessionmaker) -> None:
        self._inner = inner
        self.active = 0
        self.peak = 0
        self.total_checkouts = 0

    @asynccontextmanager
    async def __call__(self):
        self.active += 1
        self.total_checkouts += 1
        if self.active > self.peak:
            self.peak = self.active
        try:
            async with self._inner() as session:
                yield session
        finally:
            self.active -= 1


class _FakeConcurrentRunpodClient:
    """Simulates 10 concurrent RunPod workers with repeated identical progress polls."""

    def __init__(self, storage: LocalObjectStorage) -> None:
        self._storage = storage
        self._poll_counts: dict[str, int] = {}
        self._job_map: dict[str, str] = {}

    async def run(self, endpoint_id: str, payload: dict) -> dict:
        job_id = payload["input"]["job_id"]
        rp_id = f"rp-{job_id}"
        self._job_map[rp_id] = job_id
        self._poll_counts[rp_id] = 0
        return {"id": rp_id, "status": "IN_QUEUE"}

    async def status(self, endpoint_id: str, runpod_job_id: str) -> dict:
        self._poll_counts[runpod_job_id] += 1
        n = self._poll_counts[runpod_job_id]
        job_id = self._job_map[runpod_job_id]

        # Return identical IN_QUEUE twice and identical IN_PROGRESS 4 times to test dedup.
        if n <= 2:
            return {"id": runpod_job_id, "status": "IN_QUEUE"}
        if n <= 6:
            return {
                "id": runpod_job_id,
                "status": "IN_PROGRESS",
                "output": {"stage": "transcribe", "percent": 50},
            }

        transcript = Transcript(
            speakers=["SPEAKER_00"],
            segments=[
                TranscriptSegment(
                    speaker="SPEAKER_00",
                    start=0.0,
                    end=2.5,
                    text=f"raw draft for {job_id}",
                )
            ],
        )
        raw_key = f"jobs/{job_id}/transcript_raw.json"
        md_key = f"jobs/{job_id}/ROUGH-CUT.md"
        raw_bytes = transcript.model_dump_json().encode("utf-8")
        await self._storage.put(raw_key, raw_bytes, "application/json")
        await self._storage.put(md_key, b"# draft", "text/markdown")

        return {
            "id": runpod_job_id,
            "status": "COMPLETED",
            "executionTime": 1200,
            "delayTime": 200,
            "output": {
                "stages": {"transcribe": {"status": "completed", "percent": 100}},
                "speaker_roles": {"SPEAKER_00": "presenter"},
                "artifacts": [
                    {
                        "key": raw_key,
                        "kind": "transcript_before",
                        "label": "Transcript (Before Cut)",
                        "format": "json",
                        "size_bytes": len(raw_bytes),
                    },
                    {
                        "key": md_key,
                        "kind": "rough_cut_md",
                        "label": "ROUGH-CUT.md",
                        "format": "md",
                        "size_bytes": 7,
                    },
                ],
            },
        }


@pytest.mark.asyncio
async def test_ten_concurrent_runpod_transcription_jobs_release_db_during_llm(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    settings = Settings(
        app_env="test",
        database_url=f"sqlite+aiosqlite:///{tmp_path / 'scale.db'}",
        storage_dir=tmp_path / "storage",
        runpod_audio_endpoint_id="ep-test",
        runpod_poll_interval_seconds=0.005,
        deepseek_api_key="sk-test-fake",
        seed_demo=False,
    )
    engine = create_engine(settings)
    await create_db_and_tables(engine)
    raw_sessionmaker = async_sessionmaker(
        engine, class_=AsyncSession, expire_on_commit=False
    )
    counting_sm = _CountingSessionMaker(raw_sessionmaker)
    storage = LocalObjectStorage(settings.storage_dir, settings.secret_key)
    broker = InMemoryEventBroker()
    client = _FakeConcurrentRunpodClient(storage)
    runner = RunpodPipelineRunner(counting_sm, storage, broker, settings, client)

    sessions_held_when_all_ten_in_llm: list[int] = []
    in_flight_llm = 0
    peak_in_flight_llm = 0
    all_ten_entered = asyncio.Event()

    async def _fake_refine(original, **kwargs):
        nonlocal in_flight_llm, peak_in_flight_llm
        in_flight_llm += 1
        peak_in_flight_llm = max(peak_in_flight_llm, in_flight_llm)
        if in_flight_llm == 10:
            all_ten_entered.set()
        try:
            # Wait until all 10 jobs are simultaneously inside DeepSeek refinement.
            await asyncio.wait_for(all_ten_entered.wait(), timeout=5.0)
            sessions_held_when_all_ten_in_llm.append(counting_sm.active)
            await asyncio.sleep(0.02)
            return Transcript(
                speakers=original.speakers,
                segments=[
                    TranscriptSegment(
                        speaker=seg.speaker,
                        start=seg.start,
                        end=seg.end,
                        text=seg.text.replace("raw draft", "refined"),
                    )
                    for seg in original.segments
                ],
            )
        finally:
            in_flight_llm -= 1

    monkeypatch.setattr(runpod_module, "refine_transcript_with_deepseek", _fake_refine)

    config = PipelineConfig(
        noise_reduction=False,
        enhance=False,
        separate_music=False,
        separate_speakers=False,
        transcribe=True,
        rough_cut=True,
    )

    job_ids: list[str] = []
    async with raw_sessionmaker() as session:
        user = User(email="scale@parecut.app", full_name="Scale User")
        session.add(user)
        await session.flush()
        profile = UserProfile(user_id=user.id, credit_balance_minutes=Decimal("500"))
        session.add(profile)
        for i in range(10):
            key = f"uploads/{user.id}/clip_{i}.wav"
            await storage.put(key, b"RIFF0000WAVE", "audio/wav")
            job = Job(
                user_id=user.id,
                status="queued",
                source_filename=f"clip_{i}.wav",
                source_r2_key=key,
                duration_seconds=30.0,
                pipeline_config=config.model_dump(),
            )
            session.add(job)
            await session.flush()
            job_ids.append(job.id)
        await session.commit()

    # Launch all 10 jobs concurrently!
    await asyncio.gather(*(runner.run(jid) for jid in job_ids))

    # All 10 overlapped inside LLM refinement simultaneously, and 0 DB sessions were held!
    assert peak_in_flight_llm == 10
    assert len(sessions_held_when_all_ten_in_llm) == 10
    assert all(count == 0 for count in sessions_held_when_all_ten_in_llm)

    # Because duplicate IN_QUEUE / IN_PROGRESS polls were skipped, total DB checkouts
    # should stay tiny (~6 per job: load, save rp_id, queued, running, progress-50,
    # complete-read, complete-write = ~70 total, NOT 150+).
    assert counting_sm.total_checkouts <= 80

    async with raw_sessionmaker() as session:
        for jid in job_ids:
            job = await session.get(Job, jid)
            assert job is not None
            assert job.status == "completed"
            refined_json = await storage.get(f"jobs/{jid}/transcript_raw.json")
            assert f"refined for {jid}".encode("utf-8") in refined_json

    await engine.dispose()


@pytest.mark.asyncio
async def test_ten_concurrent_atomic_refunds_preserve_exact_balance(tmp_path: Path):
    settings = Settings(
        app_env="test",
        database_url=f"sqlite+aiosqlite:///{tmp_path / 'credits.db'}",
        storage_dir=tmp_path / "storage",
        seed_demo=False,
    )
    engine = create_engine(settings)
    await create_db_and_tables(engine)
    sessionmaker = async_sessionmaker(
        engine, class_=AsyncSession, expire_on_commit=False
    )

    async with sessionmaker() as session:
        user = User(email="atomic@parecut.app", full_name="Atomic User")
        session.add(user)
        await session.flush()
        profile = UserProfile(user_id=user.id, credit_balance_minutes=Decimal("100"))
        session.add(profile)
        await session.commit()
        user_id = user.id

    async def _refund_five():
        async with sessionmaker() as session:
            prof = await session.get(UserProfile, user_id)
            assert prof is not None
            # Deliberately pause after read so naive Python read-modify-write would lose updates.
            await asyncio.sleep(0.02)
            await add_ledger_entry(
                session, prof, delta=Decimal("5"), reason="job_refund"
            )
            await session.commit()

    await asyncio.gather(*(_refund_five() for _ in range(10)))

    async with sessionmaker() as session:
        final_profile = await session.get(UserProfile, user_id)
        assert final_profile is not None
        assert final_profile.credit_balance_minutes == Decimal("150")

    await engine.dispose()


@pytest.mark.asyncio
async def test_global_deepseek_semaphore_caps_concurrency_across_ten_jobs():
    in_flight = 0
    peak_in_flight = 0

    async def _handler(request: httpx.Request) -> httpx.Response:
        nonlocal in_flight, peak_in_flight
        in_flight += 1
        peak_in_flight = max(peak_in_flight, in_flight)
        try:
            body = json.loads(request.content.decode("utf-8"))
            user_payload = json.loads(body["messages"][1]["content"])
            items = user_payload["segments"]
            await asyncio.sleep(0.03)
            out = {
                "segments": [
                    {"i": item["i"], "t": item["t"], "drop": False} for item in items
                ]
            }
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": json.dumps(out)}}]},
            )
        finally:
            in_flight -= 1

    settings = Settings(
        app_env="test",
        deepseek_api_key="sk-test-fake",
        deepseek_base_url="https://mock-deepseek.local/v1",
        deepseek_model="deepseek-chat",
    )

    # 10 concurrent jobs * 60 segments (2 chunks of 30 each) = 20 chunk calls simultaneously.
    transcript = Transcript(
        speakers=["SPEAKER_00"],
        segments=[
            TranscriptSegment(
                speaker="SPEAKER_00",
                start=float(i * 2),
                end=float(i * 2 + 1.5),
                text=f"segment number {i} speech",
            )
            for i in range(60)
        ],
    )

    transport = httpx.MockTransport(_handler)
    async with httpx.AsyncClient(transport=transport) as client:
        results = await asyncio.gather(
            *(
                llm_transcript.refine_transcript_with_deepseek(
                    transcript,
                    languages=["en"],
                    arabic_dialect="auto",
                    settings=settings,
                    client=client,
                )
                for _ in range(10)
            )
        )

    assert len(results) == 10
    assert all(len(r.segments) == 60 for r in results)
    assert peak_in_flight <= llm_transcript._GLOBAL_MAX_CONCURRENCY
    assert peak_in_flight >= 4
