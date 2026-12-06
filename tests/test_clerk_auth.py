from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from httpx import ASGITransport, AsyncClient
from asgi_lifespan import LifespanManager

from app.clerk_auth import _JWKS_CLIENTS
from app.config import Settings
from app.db import create_db_and_tables
from app.main import create_app


TEST_PK = "pk_test_YmVjb21pbmctZm9hbC04MTExLmNsZXJrLmFjY291bnRzLmRldiQ"
TEST_ISSUER = "https://becoming-foal-8111.clerk.accounts.dev"


def test_settings_derives_clerk_issuer_and_jwks_from_publishable_key():
    settings = Settings(app_env="test", clerk_publishable_key=TEST_PK)
    assert settings.is_clerk_enabled() is True
    assert settings.clerk_frontend_api() == TEST_ISSUER
    assert settings.effective_clerk_issuer() == TEST_ISSUER
    assert settings.effective_clerk_jwks_url() == f"{TEST_ISSUER}/.well-known/jwks.json"


async def test_clerk_bearer_and_cookie_auth_auto_provisions_and_links_user(
    tmp_path, monkeypatch
):
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public_key = private_key.public_key()

    class FakeJWKClient:
        def get_signing_key_from_jwt(self, token: str):
            return SimpleNamespace(key=public_key)

    _JWKS_CLIENTS.clear()
    monkeypatch.setattr("app.clerk_auth._jwks_client", lambda url: FakeJWKClient())

    settings = Settings(
        _env_file=None,
        app_env="test",
        database_url=f"sqlite+aiosqlite:///{tmp_path / 'clerk.db'}",
        storage_dir=tmp_path / "storage",
        storage_backend="local",
        pipeline_runner="mock",
        mock_stage_delay_ms=0,
        clerk_publishable_key=TEST_PK,
        seed_demo=True,
    )
    app = create_app(settings)
    await create_db_and_tables(app.state.engine)

    def make_token(sub: str, email: str, name: str) -> str:
        now = datetime.now(timezone.utc)
        return jwt.encode(
            {
                "sub": sub,
                "iss": TEST_ISSUER,
                "iat": int(now.timestamp()),
                "exp": int((now + timedelta(minutes=5)).timestamp()),
                "email": email,
                "name": name,
            },
            private_key,
            algorithm="RS256",
        )

    async with LifespanManager(app):
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            cfg = await client.get("/api/auth/config")
            assert cfg.status_code == 200
            assert cfg.json()["clerk_enabled"] is True
            assert cfg.json()["clerk_publishable_key"] == TEST_PK

            # 1. Authenticate via Authorization: Bearer <clerk_jwt>
            token = make_token("user_clerk_1", "alice@example.com", "Alice")
            me1 = await client.get(
                "/api/auth/me", headers={"Authorization": f"Bearer {token}"}
            )
            assert me1.status_code == 200
            body1 = me1.json()
            assert body1["user"]["email"] == "alice@example.com"
            assert body1["user"]["full_name"] == "Alice"
            assert body1["user"]["oauth_provider"] == "clerk"
            assert body1["profile"]["credit_balance_minutes"] == 100.0

            # 2. Authenticate via __session cookie (used by <audio>, SSE, downloads)
            me2 = await client.get("/api/auth/me", cookies={"__session": token})
            assert me2.status_code == 200
            assert me2.json()["user"]["id"] == body1["user"]["id"]
            assert me2.json()["profile"]["credit_balance_minutes"] == 100.0

            # 3. Fallback cookie auth (demo account) still works when Clerk is enabled
            demo_login = await client.post(
                "/api/auth/login",
                json={"email": "demo@parecut.app", "password": "parecut-demo"},
            )
            assert demo_login.status_code == 200
            assert demo_login.json()["user"]["email"] == "demo@parecut.app"
