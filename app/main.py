import asyncio
import logging
import mimetypes
from contextlib import asynccontextmanager

# Ensure modern web/media MIME types are registered on slim container images.
mimetypes.add_type("image/webp", ".webp")
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("video/mp4", ".mp4")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("application/xml", ".xml")

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker
from sqlmodel.ext.asyncio.session import AsyncSession

from app.config import Settings, get_settings
from app.db import create_engine
from app.events import InMemoryEventBroker
from app.ratelimit import RateLimiter
from app.routers import auth, billing, jobs, profile, uploads
from app.seed import reconcile_orphan_jobs, seed_demo
from app.seo import render_seo_html
from app.services.cleanup import periodic_cleanup
from app.services.email import LogEmailSender, ResendEmailSender
from app.services.pipeline import MockPipelineRunner
from app.services.runpod import HttpRunpodClient, RunpodPipelineRunner
from app.storage import LocalObjectStorage, R2ObjectStorage

logger = logging.getLogger(__name__)


class SecurityHeadersMiddleware:
    """Pure ASGI middleware that attaches baseline security headers without buffering streams."""

    def __init__(self, app, *, is_prod: bool = False) -> None:
        self.app = app
        headers: list[tuple[bytes, bytes]] = [
            (b"x-content-type-options", b"nosniff"),
            (b"x-frame-options", b"DENY"),
            (b"referrer-policy", b"strict-origin-when-cross-origin"),
            (b"permissions-policy", b"camera=(), microphone=(), geolocation=()"),
        ]
        if is_prod:
            headers.append(
                (b"strict-transport-security", b"max-age=31536000; includeSubDomains")
            )
        self._headers = headers

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        is_hashed_asset = path.startswith("/assets/")
        is_static_media = (
            path.startswith("/brand/")
            or path.startswith("/media/")
            or path == "/favicon.png"
        )
        is_public_config = path == "/api/auth/config"

        async def send_with_headers(message) -> None:
            if message["type"] == "http.response.start":
                raw_headers = list(message.get("headers", []))
                existing = {name.lower() for name, _ in raw_headers}
                for name, value in self._headers:
                    if name not in existing:
                        raw_headers.append((name, value))
                if b"cache-control" not in existing:
                    if is_hashed_asset:
                        raw_headers.append(
                            (b"cache-control", b"public, max-age=31536000, immutable")
                        )
                    elif is_static_media:
                        raw_headers.append(
                            (
                                b"cache-control",
                                b"public, max-age=604800, stale-while-revalidate=86400",
                            )
                        )
                    elif is_public_config:
                        raw_headers.append(
                            (
                                b"cache-control",
                                b"public, max-age=300, stale-while-revalidate=60",
                            )
                        )
                    elif not path.startswith("/api/"):
                        content_type = next(
                            (v for k, v in raw_headers if k.lower() == b"content-type"),
                            b"",
                        )
                        if content_type.startswith(b"text/html"):
                            raw_headers.append(
                                (
                                    b"cache-control",
                                    b"public, max-age=60, stale-while-revalidate=300",
                                )
                            )
                message = {**message, "headers": raw_headers}
            await send(message)

        await self.app(scope, receive, send_with_headers)


_GZIP_SKIP_EXTENSIONS = (
    ".webp",
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".mp4",
    ".mp3",
    ".m4a",
    ".aac",
    ".ogg",
    ".flac",
    ".woff2",
    ".woff",
    ".zip",
)


class SafeGZipMiddleware:
    """Compress buffered HTTP responses while bypassing SSE and binary media streams."""

    def __init__(self, app, *, minimum_size: int = 1000) -> None:
        self.app = app
        self._gzip = GZipMiddleware(app, minimum_size=minimum_size)

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "")
        lower_path = path.lower()
        if (
            lower_path.endswith("/events")
            or lower_path.endswith("/source")
            or lower_path.endswith(_GZIP_SKIP_EXTENSIONS)
        ):
            await self.app(scope, receive, send)
            return
        # Never buffer or gzip HTTP Range requests (audio/video seeking & playback).
        for header_name, _ in scope.get("headers", ()):
            if header_name.lower() == b"range":
                await self.app(scope, receive, send)
                return
        await self._gzip(scope, receive, send)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    settings.validate_runtime()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if settings.is_seed_demo_enabled():
            await seed_demo(app.state.sessionmaker, app.state.storage, settings)
        await reconcile_orphan_jobs(
            app.state.sessionmaker, settings, runner=app.state.runner
        )
        cleanup_task: asyncio.Task | None = None
        if (
            settings.app_env != "test"
            and settings.orphan_upload_cleanup_interval_seconds > 0
        ):
            cleanup_task = asyncio.create_task(
                periodic_cleanup(
                    app.state.sessionmaker,
                    app.state.storage,
                    ttl_seconds=settings.orphan_upload_ttl_seconds,
                    interval_seconds=settings.orphan_upload_cleanup_interval_seconds,
                )
            )
        try:
            yield
        finally:
            if cleanup_task is not None:
                cleanup_task.cancel()
                try:
                    await cleanup_task
                except asyncio.CancelledError:
                    pass
            runpod_client = getattr(app.state, "runpod_client", None)
            if runpod_client is not None:
                await runpod_client.aclose()
            await app.state.engine.dispose()

    app = FastAPI(title="Parecut", version="0.1.0", lifespan=lifespan)
    app.add_middleware(SecurityHeadersMiddleware, is_prod=settings.app_env == "prod")
    app.add_middleware(SafeGZipMiddleware, minimum_size=1000)
    app.state.settings = settings
    app.state.rate_limiter = RateLimiter()
    settings.storage_dir.mkdir(parents=True, exist_ok=True)

    engine = create_engine(settings)
    app.state.engine = engine
    app.state.sessionmaker = async_sessionmaker(
        engine, class_=AsyncSession, expire_on_commit=False
    )
    if settings.storage_backend == "r2":
        app.state.storage = R2ObjectStorage(
            bucket=settings.r2_bucket or "",
            endpoint_url=settings.r2_endpoint_url or "",
            access_key_id=settings.r2_access_key_id or "",
            secret_access_key=settings.r2_secret_access_key or "",
            secret_key=settings.secret_key,
            region=settings.r2_region,
        )
    else:
        app.state.storage = LocalObjectStorage(settings.storage_dir, settings.secret_key)
    app.state.broker = InMemoryEventBroker()
    if settings.resend_api_key:
        app.state.email_sender = ResendEmailSender(
            settings.resend_api_key, settings.email_from
        )
    else:
        app.state.email_sender = LogEmailSender()
    if settings.pipeline_runner == "runpod":
        runpod_client = HttpRunpodClient(
            api_key=settings.runpod_api_key or "",
            base_url=settings.runpod_api_base_url,
            timeout=settings.runpod_request_timeout_seconds,
        )
        app.state.runpod_client = runpod_client
        app.state.runner = RunpodPipelineRunner(
            app.state.sessionmaker,
            app.state.storage,
            app.state.broker,
            settings,
            runpod_client,
        )
    else:
        app.state.runner = MockPipelineRunner(
            app.state.sessionmaker,
            app.state.storage,
            app.state.broker,
            settings,
        )

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(request: Request, exc: Exception):
        logger.exception(
            "Unhandled error on %s %s", request.method, request.url.path
        )
        return JSONResponse(
            status_code=500,
            content={"detail": "Internal server error"},
        )

    @app.get("/api/health")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/api/ready")
    async def ready():
        try:
            async with app.state.sessionmaker() as session:
                await session.exec(text("SELECT 1"))
        except Exception:
            logger.exception("Readiness check failed")
            return JSONResponse(
                status_code=503,
                content={"status": "unavailable", "detail": "Database unavailable"},
            )
        return {"status": "ready"}

    app.include_router(auth.router)
    app.include_router(billing.router)
    app.include_router(profile.router)
    app.include_router(uploads.router)
    app.include_router(jobs.router)

    dist = settings.frontend_dist
    assets = dist / "assets"
    if assets.is_dir():
        app.mount("/assets", StaticFiles(directory=assets), name="assets")

    index_template_cache: dict[str, tuple[int, str]] = {}

    @app.get("/{path:path}", include_in_schema=False)
    async def spa_fallback(path: str):
        if path == "api" or path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found")

        root = dist.resolve()
        if path:
            candidate = (root / path).resolve()
            try:
                candidate.relative_to(root)
            except ValueError:
                candidate = None
            if candidate is not None and candidate.is_file():
                return FileResponse(candidate)

        index = dist / "index.html"
        if index.is_file():
            mtime_ns = index.stat().st_mtime_ns
            cached = index_template_cache.get("index")
            if cached is None or cached[0] != mtime_ns:
                template_html = index.read_text(encoding="utf-8")
                index_template_cache["index"] = (mtime_ns, template_html)
            else:
                template_html = cached[1]
            rendered = render_seo_html(template_html, path)
            return HTMLResponse(
                content=rendered,
                headers={"Cache-Control": "no-cache"},
            )
        return PlainTextResponse(
            "Frontend build not found. Run `npm run build` in web/.",
            status_code=404,
        )

    return app


app = create_app()
