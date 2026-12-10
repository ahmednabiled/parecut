import pytest
from httpx import ASGITransport, AsyncClient

from app.config import Settings
from app.db import create_db_and_tables
from app.main import create_app


@pytest.fixture
def settings(tmp_path):
    return Settings(
        app_env="test",
        secret_key="test-secret-key-with-at-least-32-bytes",
        database_url=f"sqlite+aiosqlite:///{tmp_path / 'test.db'}",
        storage_dir=tmp_path / "storage",
        storage_backend="local",
        pipeline_runner="mock",
        mock_stage_delay_ms=0,
        seed_demo=False,
        clerk_publishable_key=None,
        clerk_secret_key=None,
        paddle_client_token=None,
        paddle_webhook_secret=None,
        deepseek_api_key=None,
    )


@pytest.fixture
async def app(settings):
    application = create_app(settings)
    await create_db_and_tables(application.state.engine)
    yield application


@pytest.fixture
async def client(app):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c
