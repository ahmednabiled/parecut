from httpx import ASGITransport, AsyncClient

from app.models import JobArtifact
from app.renderers import render_transcript
from app.routers.jobs import CONTENT_MEDIA_TYPES
from parecut_engine.schemas import Transcript, TranscriptSegment, TranscriptWord
from tests.helpers import make_wav, register, upload


def test_mp3_artifacts_are_served_as_audio_mpeg():
    assert CONTENT_MEDIA_TYPES["mp3"] == "audio/mpeg"


async def _create_job(client) -> dict:
    await register(client)
    key = await upload(client, make_wav(2))
    response = await client.post(
        "/api/jobs",
        json={"upload_key": key, "source_filename": "clip.wav", "fps": "25", "pipeline": {}},
    )
    return response.json()


async def test_list_and_detail_return_only_own_jobs(app, client):
    job = await _create_job(client)
    listed = await client.get("/api/jobs")
    assert [row["id"] for row in listed.json()] == [job["id"]]
    assert (await client.get(f"/api/jobs/{job['id']}")).status_code == 200

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as other:
        await register(other, email="b@example.com")
        assert (await other.get(f"/api/jobs/{job['id']}")).status_code == 404
        assert (await other.get("/api/jobs")).json() == []


async def test_text_artifact_download_serves_same_origin_content(app, client):
    job = await _create_job(client)
    key = f"jobs/{job['id']}/ROUGH-CUT.md"
    await app.state.storage.put(key, b"# Spec\n", "text/markdown")
    async with app.state.sessionmaker() as session:
        artifact = JobArtifact(
            job_id=job["id"],
            kind="rough_cut_md",
            label="ROUGH-CUT.md",
            format="md",
            r2_key=key,
            size_bytes=7,
        )
        session.add(artifact)
        await session.commit()
        await session.refresh(artifact)
        artifact_id = artifact.id

    response = await client.get(
        f"/api/jobs/{job['id']}/artifacts/{artifact_id}/download"
    )

    assert response.status_code == 200
    assert response.text == "# Spec\n"
    assert response.headers["content-type"].startswith("text/markdown")
    assert "attachment" in response.headers["content-disposition"]


async def test_download_redirects_to_signed_url_and_hides_foreign_artifacts(app, client):
    job = await _create_job(client)
    async with app.state.sessionmaker() as session:
        artifact = JobArtifact(
            job_id=job["id"],
            kind="enhanced_audio",
            label="Demo — Enhanced",
            format="wav",
            r2_key="jobs/demo.wav",
            size_bytes=4,
        )
        session.add(artifact)
        await session.commit()
        await session.refresh(artifact)
        artifact_id = artifact.id

    path = f"/api/jobs/{job['id']}/artifacts/{artifact_id}/download"
    response = await client.get(path, follow_redirects=False)
    assert response.status_code == 302
    assert "/api/uploads/download/" in response.headers["location"]

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as other:
        await register(other, email="b@example.com")
        assert (await other.get(path)).status_code == 404


async def test_patch_transcript_regenerates_all_transcript_and_rough_cut_artifacts(app, client):
    job = await _create_job(client)
    job_id = job["id"]
    initial = Transcript(
        speakers=["SPEAKER_01"],
        segments=[
            TranscriptSegment(
                speaker="SPEAKER_01",
                start=0.5,
                end=2.5,
                text="hello raw world",
                words=[
                    TranscriptWord(start=0.5, end=1.0, text="hello"),
                    TranscriptWord(start=1.1, end=1.6, text="raw"),
                    TranscriptWord(start=1.7, end=2.5, text="world"),
                ],
            )
        ],
    )
    before_json_key = f"jobs/{job_id}/transcript_raw.json"
    before_srt_key = f"jobs/{job_id}/transcript_before.srt"
    after_srt_key = f"jobs/{job_id}/transcript_after.srt"
    rough_key = f"jobs/{job_id}/ROUGH-CUT.md"

    before_json_bytes = render_transcript(
        initial, [], {}, "25", variant="before", fmt="json"
    ).encode("utf-8")
    before_srt_bytes = render_transcript(
        initial, [], {}, "25", variant="before", fmt="srt"
    ).encode("utf-8")
    after_srt_bytes = render_transcript(
        initial, [], {}, "25", variant="after", fmt="srt"
    ).encode("utf-8")
    rough_bytes = b"# Old\n"

    await app.state.storage.put(before_json_key, before_json_bytes, "application/json")
    await app.state.storage.put(before_srt_key, before_srt_bytes, "application/x-subrip")
    await app.state.storage.put(after_srt_key, after_srt_bytes, "application/x-subrip")
    await app.state.storage.put(rough_key, rough_bytes, "text/markdown")

    async with app.state.sessionmaker() as session:
        session.add_all(
            [
                JobArtifact(
                    job_id=job_id,
                    kind="transcript_before",
                    label="Transcript (Before Cut)",
                    format="json",
                    r2_key=before_json_key,
                    size_bytes=len(before_json_bytes),
                ),
                JobArtifact(
                    job_id=job_id,
                    kind="transcript_before",
                    label="Transcript (Before Cut)",
                    format="srt",
                    r2_key=before_srt_key,
                    size_bytes=len(before_srt_bytes),
                ),
                JobArtifact(
                    job_id=job_id,
                    kind="transcript_after",
                    label="Transcript (After Cut)",
                    format="srt",
                    r2_key=after_srt_key,
                    size_bytes=len(after_srt_bytes),
                ),
                JobArtifact(
                    job_id=job_id,
                    kind="rough_cut_md",
                    label="ROUGH-CUT.md",
                    format="md",
                    r2_key=rough_key,
                    size_bytes=len(rough_bytes),
                ),
            ]
        )
        await session.commit()

    response = await client.patch(
        f"/api/jobs/{job_id}/transcript",
        json={"edits": [{"start": 0.5, "end": 2.5, "text": "hello edited world"}]},
    )
    assert response.status_code == 200

    updated_json = (await app.state.storage.get(before_json_key)).decode("utf-8")
    updated_before_srt = (await app.state.storage.get(before_srt_key)).decode("utf-8")
    updated_after_srt = (await app.state.storage.get(after_srt_key)).decode("utf-8")
    updated_rough = (await app.state.storage.get(rough_key)).decode("utf-8")

    assert "hello edited world" in updated_json
    assert "hello edited world" in updated_before_srt
    assert "hello edited world" in updated_after_srt
    assert "hello edited world" in updated_rough
    assert "## Word-Level Transcription" in updated_rough
