import time
from collections.abc import AsyncIterator
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from fastapi import Request
from sqlalchemy import event, exc
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine
from sqlmodel import SQLModel
from sqlmodel.ext.asyncio.session import AsyncSession

import app.models  # noqa: F401 - registers tables on SQLModel.metadata
from app.config import Settings

_IDLE_PING_THRESHOLD_SECONDS = 30.0


def normalize_database_url(url: str) -> str:
    """Normalize Postgres URLs from PaaS providers (e.g. Neon) to SQLAlchemy's asyncpg driver."""
    if url.startswith("postgres://"):
        url = "postgresql+asyncpg://" + url.removeprefix("postgres://")
    elif url.startswith("postgresql://"):
        url = "postgresql+asyncpg://" + url.removeprefix("postgresql://")

    if not url.startswith("postgresql+asyncpg://"):
        return url

    parts = urlsplit(url)
    if not parts.query:
        return url

    params: list[tuple[str, str]] = []
    has_ssl = False
    ssl_value: str | None = None
    for key, value in parse_qsl(parts.query, keep_blank_values=True):
        if key == "channel_binding":
            continue
        if key == "sslmode":
            if value and value != "disable":
                ssl_value = "require"
            continue
        if key == "ssl":
            has_ssl = True
        params.append((key, value))
    if ssl_value and not has_ssl:
        params.append(("ssl", ssl_value))

    return urlunsplit(parts._replace(query=urlencode(params)))


def create_engine(settings: Settings) -> AsyncEngine:
    url = normalize_database_url(settings.database_url)
    is_postgres = url.startswith("postgresql+")
    kwargs: dict = {"echo": False, "pool_pre_ping": not is_postgres}
    if is_postgres:
        kwargs.update(
            pool_size=settings.db_pool_size,
            max_overflow=settings.db_max_overflow,
            pool_recycle=240,
        )
    engine = create_async_engine(url, **kwargs)
    if is_postgres:
        # Avoid paying an extra WAN `SELECT 1` round-trip on every active request
        # while still verifying pooled connections that sat idle >30s (e.g. Neon suspend).
        @event.listens_for(engine.sync_engine, "checkin")
        def _mark_checkin(_dbapi_connection, connection_record) -> None:
            connection_record.info["last_checkin"] = time.monotonic()

        @event.listens_for(engine.sync_engine, "checkout")
        def _ping_if_idle(dbapi_connection, connection_record, _connection_proxy) -> None:
            last_checkin = connection_record.info.get("last_checkin")
            if (
                last_checkin is not None
                and (time.monotonic() - last_checkin) > _IDLE_PING_THRESHOLD_SECONDS
            ):
                try:
                    alive = engine.sync_engine.dialect.do_ping(dbapi_connection)
                except Exception as err:
                    raise exc.DisconnectionError("Stale idle connection") from err
                if not alive:
                    raise exc.DisconnectionError("Stale idle connection")
    elif url.startswith("sqlite") and ":memory:" not in url:

        @event.listens_for(engine.sync_engine, "connect")
        def _set_sqlite_pragmas(dbapi_connection, _connection_record) -> None:
            cursor = dbapi_connection.cursor()
            try:
                cursor.execute("PRAGMA journal_mode=WAL")
                cursor.execute("PRAGMA busy_timeout=5000")
            finally:
                cursor.close()

    return engine


async def create_db_and_tables(engine: AsyncEngine) -> None:
    async with engine.begin() as conn:
        await conn.run_sync(SQLModel.metadata.create_all)


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    async with request.app.state.sessionmaker() as session:
        yield session
