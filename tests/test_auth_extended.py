from urllib.parse import parse_qs, urlparse

from app.config import Settings
from app.routers import auth as auth_router
from app.security import create_password_reset_token, decode_session_token


async def test_auth_config_and_prod_demo_gate(app, client, tmp_path):
    res = await client.get("/api/auth/config")
    assert res.status_code == 200
    assert res.json() == {
        "demo_enabled": False,
        "google_enabled": False,
        "clerk_enabled": False,
        "clerk_publishable_key": None,
    }

    prod_settings = Settings(
        _env_file=None,
        app_env="prod",
        secret_key="a-very-strong-production-secret-key-32-plus",
        database_url=f"sqlite+aiosqlite:///{tmp_path / 'prod.db'}",
        storage_dir=tmp_path / "prod_storage",
        google_client_id="gid",
        google_client_secret="gsecret",
    )
    assert prod_settings.is_seed_demo_enabled() is False
    assert prod_settings.is_google_oauth_enabled() is True

    dev_settings = Settings(
        _env_file=None,
        app_env="dev",
        database_url=f"sqlite+aiosqlite:///{tmp_path / 'dev.db'}",
        storage_dir=tmp_path / "dev_storage",
    )
    assert dev_settings.is_seed_demo_enabled() is True
    assert dev_settings.is_google_oauth_enabled() is False


async def test_forgot_and_reset_password_invalidates_token_on_reuse(app, client):
    await client.post(
        "/api/auth/register",
        json={"email": "reset@example.com", "password": "oldpassword1", "full_name": "R"},
    )
    await client.post("/api/auth/logout")

    # Unknown email still returns 200 and sends nothing
    unknown = await client.post(
        "/api/auth/forgot-password", json={"email": "nobody@example.com"}
    )
    assert unknown.status_code == 200
    assert app.state.email_sender.sent == []

    # Known email sends reset link
    known = await client.post(
        "/api/auth/forgot-password", json={"email": "reset@example.com"}
    )
    assert known.status_code == 200
    assert len(app.state.email_sender.sent) == 1
    to_email, reset_url = app.state.email_sender.sent[0]
    assert to_email == "reset@example.com"
    token = parse_qs(urlparse(reset_url).query)["token"][0]

    # Reset token must NOT work as a session cookie
    assert decode_session_token(token, app.state.settings) is None

    # Perform password reset
    reset = await client.post(
        "/api/auth/reset-password",
        json={"token": token, "new_password": "newpassword2"},
    )
    assert reset.status_code == 204

    # Old password fails, new password succeeds
    assert (
        await client.post(
            "/api/auth/login",
            json={"email": "reset@example.com", "password": "oldpassword1"},
        )
    ).status_code == 401
    assert (
        await client.post(
            "/api/auth/login",
            json={"email": "reset@example.com", "password": "newpassword2"},
        )
    ).status_code == 200

    # Reusing the same token fails because password fingerprint changed
    reuse = await client.post(
        "/api/auth/reset-password",
        json={"token": token, "new_password": "anotherpass3"},
    )
    assert reuse.status_code == 400


async def test_change_password_requires_valid_current_password(client):
    await client.post(
        "/api/auth/register",
        json={"email": "cp@example.com", "password": "password123", "full_name": "CP"},
    )
    bad = await client.post(
        "/api/auth/change-password",
        json={"current_password": "wrongpassword", "new_password": "newpassword456"},
    )
    assert bad.status_code == 400

    ok = await client.post(
        "/api/auth/change-password",
        json={"current_password": "password123", "new_password": "newpassword456"},
    )
    assert ok.status_code == 204

    await client.post("/api/auth/logout")
    assert (
        await client.post(
            "/api/auth/login",
            json={"email": "cp@example.com", "password": "newpassword456"},
        )
    ).status_code == 200


async def test_google_oauth_flow_creates_and_links_accounts(app, client, monkeypatch):
    # Unconfigured returns 503
    unconf = await client.get("/api/auth/google/start", follow_redirects=False)
    assert unconf.status_code == 503

    app.state.settings.google_client_id = "test-google-client"
    app.state.settings.google_client_secret = "test-google-secret"

    cfg = await client.get("/api/auth/config")
    assert cfg.json()["google_enabled"] is True

    # Start OAuth with unsafe next -> sanitized to "/"
    start = await client.get(
        "/api/auth/google/start?next=//evil.example.com", follow_redirects=False
    )
    assert start.status_code == 302
    assert "accounts.google.com/o/oauth2/v2/auth" in start.headers["location"]
    state = parse_qs(urlparse(start.headers["location"]).query)["state"][0]
    assert "parecut_oauth_state" in start.cookies

    # Tampered state rejected
    bad_state = await client.get(
        "/api/auth/google/callback?code=abc&state=tampered", follow_redirects=False
    )
    assert bad_state.status_code == 400

    async def fake_exchange(code, redirect_uri, settings):
        assert code == "auth-code-1"
        return {
            "sub": "google-sub-1",
            "email": "oauth.user@example.com",
            "email_verified": True,
            "name": "OAuth User",
            "picture": "https://example.com/avatar.png",
        }

    monkeypatch.setattr(auth_router, "_exchange_google_code", fake_exchange)

    cb = await client.get(
        f"/api/auth/google/callback?code=auth-code-1&state={state}",
        follow_redirects=False,
    )
    assert cb.status_code == 302
    assert cb.headers["location"] == "/"
    assert "parecut_session" in cb.cookies

    me = (await client.get("/api/auth/me")).json()
    assert me["user"]["email"] == "oauth.user@example.com"
    assert me["user"]["has_password"] is False
    assert me["user"]["oauth_provider"] == "google"
    assert me["profile"]["credit_balance_minutes"] == 100

    # Password login on passwordless OAuth user returns 401 cleanly
    await client.post("/api/auth/logout")
    pw_login = await client.post(
        "/api/auth/login",
        json={"email": "oauth.user@example.com", "password": "anything123"},
    )
    assert pw_login.status_code == 401


def test_password_reset_token_helper_respects_fingerprint(settings):
    token = create_password_reset_token("u-1", "hash-a", settings)
    assert decode_session_token(token, settings) is None
