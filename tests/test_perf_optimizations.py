import mimetypes
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

from app.config import Settings
from app.main import create_app
from app.routers.jobs import MEDIA_SIZE_CACHE, media_response


def test_webp_and_woff2_mime_types_registered():
    assert mimetypes.guess_type("poster.webp")[0] == "image/webp"
    assert mimetypes.guess_type("font.woff2")[0] == "font/woff2"
    assert mimetypes.guess_type("launch.mp4")[0] == "video/mp4"


@pytest.mark.asyncio
async def test_static_cache_control_and_gzip_bypass(tmp_path: Path):
    from httpx import ASGITransport, AsyncClient

    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "brand").mkdir(parents=True)
    (dist / "media").mkdir(parents=True)
    (dist / "index.html").write_text("<!doctype html><html><body>Parecut</body></html>", encoding="utf-8")
    (dist / "assets" / "app-abc123.js").write_text("console.log('hi');" * 200, encoding="utf-8")
    (dist / "brand" / "logo.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 2000)
    (dist / "media" / "poster.webp").write_bytes(b"RIFF\x00\x00\x00\x00WEBP" + b"0" * 2000)

    settings = Settings(
        app_env="test",
        database_url=f"sqlite+aiosqlite:///{tmp_path / 'perf.db'}",
        storage_dir=tmp_path / "storage",
        frontend_dist=dist,
        seed_demo=False,
    )
    app = create_app(settings)
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # Hashed asset gets 1-year immutable cache + gzip
        res_asset = await client.get(
            "/assets/app-abc123.js", headers={"Accept-Encoding": "gzip"}
        )
        assert res_asset.status_code == 200
        assert "immutable" in res_asset.headers["cache-control"]
        assert "max-age=31536000" in res_asset.headers["cache-control"]

        # WebP media gets image/webp + 7-day cache + NO gzip waste
        res_webp = await client.get(
            "/media/poster.webp", headers={"Accept-Encoding": "gzip"}
        )
        assert res_webp.status_code == 200
        assert res_webp.headers["content-type"] == "image/webp"
        assert "max-age=604800" in res_webp.headers["cache-control"]
        assert res_webp.headers.get("content-encoding") != "gzip"

        # Brand PNG gets 7-day cache + NO gzip waste
        res_png = await client.get(
            "/brand/logo.png", headers={"Accept-Encoding": "gzip"}
        )
        assert res_png.status_code == 200
        assert "max-age=604800" in res_png.headers["cache-control"]
        assert res_png.headers.get("content-encoding") != "gzip"

        # Public auth config gets 5-min public cache
        res_cfg = await client.get("/api/auth/config")
        assert res_cfg.status_code == 200
        assert "max-age=300" in res_cfg.headers["cache-control"]

        # SPA HTML gets cache-control with stale-while-revalidate
        res_html = await client.get("/")
        assert res_html.status_code == 200
        assert "stale-while-revalidate" in res_html.headers["cache-control"]

    await app.state.engine.dispose()


@pytest.mark.asyncio
async def test_media_response_caches_immutable_object_size():
    from starlette.requests import Request

    MEDIA_SIZE_CACHE.clear()
    storage = AsyncMock()
    storage.stat_size = AsyncMock(return_value=1024)
    storage.iter_range = lambda _k, s, e: iter([b"x" * (e - s + 1)])

    scope = {
        "type": "http",
        "method": "GET",
        "path": "/api/jobs/j1/source",
        "headers": [(b"range", b"bytes=0-127")],
    }
    req = Request(scope)

    res1 = await media_response(req, storage, "jobs/j1/source.mp3", "audio/mpeg", "source.mp3")
    res2 = await media_response(req, storage, "jobs/j1/source.mp3", "audio/mpeg", "source.mp3")

    assert res1.status_code == 206
    assert res2.status_code == 206
    # Second range seek uses MEDIA_SIZE_CACHE instead of hitting R2 HEAD again.
    assert storage.stat_size.await_count == 1
    assert "max-age=86400" in res1.headers["cache-control"]
