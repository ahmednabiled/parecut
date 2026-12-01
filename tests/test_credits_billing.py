from decimal import Decimal

from sqlmodel import select

from app.models import CreditLedger, UserProfile
from app.services.credits import calculate_job_credits
from app.services.pipeline import NullPipelineRunner
from app.services.runpod import RunpodPipelineRunner
from parecut_engine.schemas import PipelineConfig
from tests.helpers import make_wav, register, upload
from tests.test_runpod_runner import FakeRunpodClient, RecordingBroker


def test_calculate_job_credits_per_stage_and_duration():
    denoise = PipelineConfig(
        noise_reduction=True,
        enhance=False,
        separate_music=False,
        separate_speakers=False,
        transcribe=False,
        rough_cut=False,
    )
    assert calculate_job_credits(30, denoise) == Decimal("1")
    assert calculate_job_credits(61, denoise) == Decimal("2")

    music = PipelineConfig(
        noise_reduction=False,
        enhance=False,
        separate_music=True,
        separate_speakers=False,
        transcribe=False,
        rough_cut=False,
    )
    assert calculate_job_credits(60, music) == Decimal("2")

    speakers = PipelineConfig(
        noise_reduction=False,
        enhance=False,
        separate_music=False,
        separate_speakers=True,
        transcribe=False,
        rough_cut=False,
    )
    assert calculate_job_credits(60, speakers) == Decimal("2")

    transcribe_1 = PipelineConfig(
        noise_reduction=False,
        enhance=False,
        separate_music=False,
        separate_speakers=False,
        transcribe=True,
        rough_cut=True,
        transcription_languages=["en"],
    )
    assert calculate_job_credits(60, transcribe_1) == Decimal("2")

    transcribe_2 = PipelineConfig(
        noise_reduction=False,
        enhance=False,
        separate_music=False,
        separate_speakers=False,
        transcribe=True,
        rough_cut=True,
        transcription_languages=["en", "ar"],
    )
    assert calculate_job_credits(60, transcribe_2) == Decimal("3")

    enhance_nodereverb = PipelineConfig(
        noise_reduction=False,
        enhance=True,
        dereverb=False,
        separate_music=False,
        separate_speakers=False,
        transcribe=False,
        rough_cut=False,
    )
    assert calculate_job_credits(60, enhance_nodereverb) == Decimal("3")

    enhance_dereverb = PipelineConfig(
        noise_reduction=False,
        enhance=True,
        dereverb=True,
        separate_music=False,
        separate_speakers=False,
        transcribe=False,
        rough_cut=False,
    )
    assert calculate_job_credits(60, enhance_dereverb) == Decimal("4")
    assert calculate_job_credits(125, enhance_dereverb) == Decimal("12")

    draft = PipelineConfig(
        noise_reduction=False,
        enhance=False,
        separate_music=False,
        separate_speakers=False,
        transcribe=False,
        rough_cut=False,
    )
    assert calculate_job_credits(60, draft) == Decimal("0")


async def test_effect_refund_matches_weighted_reserve_and_logs_gpu_seconds(app, client):
    app.state.runner = NullPipelineRunner()
    await register(client)
    key = await upload(client, make_wav(2))
    parent = (
        await client.post(
            "/api/jobs",
            json={
                "upload_key": key,
                "source_filename": "clip.wav",
                "fps": "25",
                "draft": True,
            },
        )
    ).json()

    # Apply enhance (with dereverb=True -> 4 credits)
    effect1 = (
        await client.post(
            f"/api/jobs/{parent['id']}/effects",
            json={"effect": "enhance", "dereverb": True},
        )
    ).json()

    # Balance dropped 100 -> 96
    profile = (await client.get("/api/profile")).json()["profile"]
    assert profile["credit_balance_minutes"] == 96.0

    # Fail via RunPod -> exact +4 refund back to 100
    app.state.settings.runpod_audio_endpoint_id = "ep-audio"
    failing_runpod = FakeRunpodClient([{"id": "rp-1", "status": "FAILED"}])
    await RunpodPipelineRunner(
        app.state.sessionmaker,
        app.state.storage,
        RecordingBroker(),
        app.state.settings,
        failing_runpod,
    ).run(effect1["id"])

    profile = (await client.get("/api/profile")).json()["profile"]
    assert profile["credit_balance_minutes"] == 100.0

    # Apply denoise (1 credit) and complete with RunPod executionTime/delayTime
    effect2 = (
        await client.post(
            f"/api/jobs/{parent['id']}/effects",
            json={"effect": "noise_reduction"},
        )
    ).json()
    ok_runpod = FakeRunpodClient(
        [
            {
                "id": "rp-1",
                "status": "COMPLETED",
                "executionTime": 12500,
                "delayTime": 1500,
                "output": {"artifacts": [], "speaker_roles": {}},
            }
        ]
    )
    await RunpodPipelineRunner(
        app.state.sessionmaker,
        app.state.storage,
        RecordingBroker(),
        app.state.settings,
        ok_runpod,
    ).run(effect2["id"])

    async with app.state.sessionmaker() as session:
        settle = (
            await session.exec(
                select(CreditLedger).where(
                    CreditLedger.job_id == effect2["id"],
                    CreditLedger.reason == "job_settle",
                )
            )
        ).one()
        assert settle.gpu_seconds_internal == 14.0
        prof = (await session.exec(select(UserProfile))).one()
        assert prof.credit_balance_minutes == Decimal("99")


async def test_billing_packs_and_checkout(client):
    packs_res = await client.get("/api/billing/packs")
    assert packs_res.status_code == 200
    packs = packs_res.json()
    assert [p["price_usd"] for p in packs] == [2, 5, 10, 25, 50, 100]
    assert [p["credits"] for p in packs] == [400, 1000, 2100, 5500, 11500, 24000]

    unauth = await client.post("/api/billing/checkout", json={"pack_id": "pack_10"})
    assert unauth.status_code == 401

    await register(client)
    missing = await client.post("/api/billing/checkout", json={"pack_id": "nonexistent"})
    assert missing.status_code == 404

    ok = await client.post("/api/billing/checkout", json={"pack_id": "pack_10"})
    assert ok.status_code == 200
    assert ok.json()["status"] == "coming_soon"
    assert ok.json()["pack_id"] == "pack_10"


async def test_peaks_streams_local_file_without_loading_audio_via_storage_get(
    app, client, monkeypatch
):
    await register(client)
    key = await upload(client, make_wav(2))
    job = (
        await client.post(
            "/api/jobs",
            json={
                "upload_key": key,
                "source_filename": "clip.wav",
                "fps": "25",
                "draft": True,
            },
        )
    ).json()

    original_get = app.state.storage.get
    called_keys = []

    async def tracked_get(k: str):
        called_keys.append(k)
        return await original_get(k)

    monkeypatch.setattr(app.state.storage, "get", tracked_get)
    res = await client.get(job["source_peaks_url"])
    assert res.status_code == 200
    assert len(res.json()["peaks"]) > 0
    assert key not in called_keys
