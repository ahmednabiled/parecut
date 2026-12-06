import asyncio
import subprocess
from decimal import Decimal

import pytest
from fastapi import HTTPException
from sqlmodel import select

from app.models import CreditLedger, UserProfile
from app.routers import jobs as jobs_router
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


async def test_paddle_checkout_and_idempotent_webhook(app, client):
    import hashlib
    import hmac
    import json
    import time

    webhook_secret = "pdl_ntfset_test_secret_123456"
    app.state.settings.paddle_environment = "sandbox"
    app.state.settings.paddle_client_token = "test_client_token_abc"
    app.state.settings.paddle_webhook_secret = webhook_secret
    app.state.settings.paddle_price_pack_10 = "pri_test_pack_10"

    await register(client, email="buyer@parecut.app")
    me = (await client.get("/api/auth/me")).json()
    user_id = me["user"]["id"]

    checkout_res = await client.post("/api/billing/checkout", json={"pack_id": "pack_10"})
    assert checkout_res.status_code == 200
    body = checkout_res.json()
    assert body["status"] == "ready"
    assert body["provider"] == "paddle"
    assert body["environment"] == "sandbox"
    assert body["client_token"] == "test_client_token_abc"
    assert body["price_id"] == "pri_test_pack_10"
    assert body["customer_email"] == "buyer@parecut.app"
    assert body["custom_data"] == {"user_id": user_id, "pack_id": "pack_10"}

    def sign(raw: bytes) -> str:
        ts = str(int(time.time()))
        digest = hmac.new(
            webhook_secret.encode("utf-8"),
            f"{ts}:".encode("utf-8") + raw,
            hashlib.sha256,
        ).hexdigest()
        return f"ts={ts};h1={digest}"

    event_payload = {
        "event_type": "transaction.completed",
        "data": {
            "id": "txn_test_001",
            "custom_data": {"user_id": user_id, "pack_id": "pack_10"},
            "items": [{"price": {"id": "pri_test_pack_10"}, "quantity": 1}],
        },
    }
    raw_event = json.dumps(event_payload).encode("utf-8")

    # Invalid signature rejected
    bad_res = await client.post(
        "/api/billing/webhook/paddle",
        content=raw_event,
        headers={"Paddle-Signature": "ts=123;h1=deadbeef"},
    )
    assert bad_res.status_code == 401

    # Valid signature credits 2100 credits (100 signup + 2100 = 2200)
    ok_res = await client.post(
        "/api/billing/webhook/paddle",
        content=raw_event,
        headers={"Paddle-Signature": sign(raw_event)},
    )
    assert ok_res.status_code == 200
    assert ok_res.json() == {"status": "credited"}

    profile = (await client.get("/api/profile")).json()["profile"]
    assert profile["credit_balance_minutes"] == 2200.0

    # Duplicate delivery is idempotent
    dup_res = await client.post(
        "/api/billing/webhook/paddle",
        content=raw_event,
        headers={"Paddle-Signature": sign(raw_event)},
    )
    assert dup_res.status_code == 200
    assert dup_res.json() == {"status": "already_processed"}
    profile = (await client.get("/api/profile")).json()["profile"]
    assert profile["credit_balance_minutes"] == 2200.0

    # Approved refund deducts purchased credits idempotently
    refund_payload = {
        "event_type": "adjustment.updated",
        "data": {
            "id": "adj_test_001",
            "transaction_id": "txn_test_001",
            "action": "refund",
            "status": "approved",
        },
    }
    raw_refund = json.dumps(refund_payload).encode("utf-8")
    refund_res = await client.post(
        "/api/billing/webhook/paddle",
        content=raw_refund,
        headers={"Paddle-Signature": sign(raw_refund)},
    )
    assert refund_res.status_code == 200
    assert refund_res.json() == {"status": "refunded"}
    profile = (await client.get("/api/profile")).json()["profile"]
    assert profile["credit_balance_minutes"] == 100.0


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


def test_compute_peaks_from_input_http_reconnect_and_timeout(monkeypatch):
    captured: dict[str, object] = {}

    def fake_run(cmd, **kwargs):
        captured["cmd"] = cmd
        captured["kwargs"] = kwargs
        raise subprocess.TimeoutExpired(cmd=cmd, timeout=kwargs["timeout"])

    monkeypatch.setattr(jobs_router.subprocess, "run", fake_run)

    with pytest.raises(HTTPException) as exc_info:
        jobs_router.compute_peaks_from_input(
            "https://example.r2.cloudflarestorage.com/audio.mp3?X-Amz-Signature=secret",
            120,
        )

    cmd = captured["cmd"]
    assert isinstance(cmd, list)
    i_index = cmd.index("-i")
    assert cmd[:i_index] == [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-reconnect",
        "1",
        "-reconnect_streamed",
        "1",
        "-reconnect_delay_max",
        "5",
    ]
    assert captured["kwargs"]["timeout"] == jobs_router.PEAKS_FFMPEG_TIMEOUT_SECONDS
    assert exc_info.value.status_code == 504


async def test_peaks_payload_deduplicates_concurrent_requests(
    app, client, monkeypatch
):
    await register(client)
    key = await upload(client, make_wav(2))
    calls = 0

    def fake_compute(source, points):
        nonlocal calls
        calls += 1
        import time

        time.sleep(0.05)
        return [0.25, 0.75]

    monkeypatch.setattr(jobs_router, "compute_peaks_from_input", fake_compute)

    res1, res2 = await asyncio.gather(
        jobs_router.peaks_payload(app.state.storage, key, 137),
        jobs_router.peaks_payload(app.state.storage, key, 137),
    )

    assert calls == 1
    assert res1 == {"peaks": [0.25, 0.75]}
    assert res2 == {"peaks": [0.25, 0.75]}


async def test_peaks_cache_header_and_cleanup_on_delete(app, client):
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

    peaks_res = await client.get(job["source_peaks_url"])
    assert peaks_res.status_code == 200
    assert peaks_res.headers.get("cache-control") == "private, max-age=3600"

    cache_object = jobs_router._peaks_cache_object(key, jobs_router.PEAKS_DEFAULT_POINTS)
    assert await app.state.storage.exists(cache_object)

    del_res = await client.delete(f"/api/jobs/{job['id']}")
    assert del_res.status_code == 204
    assert not await app.state.storage.exists(cache_object)
    assert (key, jobs_router.PEAKS_DEFAULT_POINTS) not in jobs_router.PEAKS_CACHE
