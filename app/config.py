import base64
from decimal import Decimal
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


DEFAULT_DEV_SECRET = "dev-only-insecure-secret-change-me"


class Settings(BaseSettings):
    app_env: Literal["dev", "test", "prod"] = "dev"
    secret_key: str = DEFAULT_DEV_SECRET
    database_url: str = "sqlite+aiosqlite:///./var/parecut.db"
    db_pool_size: int = 10
    db_max_overflow: int = 20
    storage_dir: Path = Path("var/storage")
    storage_backend: Literal["local", "r2"] = "local"
    r2_account_id: str | None = None
    r2_access_key_id: str | None = None
    r2_secret_access_key: str | None = None
    r2_bucket: str | None = None
    r2_endpoint_url: str | None = None
    r2_region: str = "auto"
    public_base_url: str = "http://localhost:8000"
    pipeline_runner: Literal["mock", "runpod"] = "mock"
    runpod_api_key: str | None = None
    runpod_audio_endpoint_id: str | None = None
    runpod_separate_endpoint_id: str | None = None
    runpod_api_base_url: str = "https://api.runpod.ai/v2"
    runpod_poll_interval_seconds: float = 2.0
    runpod_job_timeout_seconds: int = 14_400
    runpod_url_ttl_seconds: int = 21_600
    runpod_request_timeout_seconds: float = 30.0
    session_cookie: str = "parecut_session"
    session_ttl_days: int = 7
    signup_bonus_minutes: Decimal = Decimal("100")
    max_upload_bytes: int = 2_147_483_648
    upload_url_ttl_seconds: int = 900
    download_url_ttl_seconds: int = 900
    mock_stage_delay_ms: int = 1500
    seed_demo: bool | None = None
    clerk_publishable_key: str | None = None
    clerk_secret_key: str | None = None
    clerk_jwks_url: str | None = None
    clerk_issuer: str | None = None
    paddle_environment: Literal["sandbox", "production"] = "production"
    paddle_client_token: str | None = None
    paddle_webhook_secret: str | None = None
    paddle_price_pack_2: str | None = None
    paddle_price_pack_5: str | None = None
    paddle_price_pack_10: str | None = None
    paddle_price_pack_25: str | None = None
    paddle_price_pack_50: str | None = None
    paddle_price_pack_100: str | None = None
    deepseek_api_key: str | None = None
    deepseek_base_url: str = "https://api.deepseek.com/v1"
    deepseek_model: str = "deepseek-chat"
    deepseek_timeout_seconds: float = 60.0
    google_client_id: str | None = None
    google_client_secret: str | None = None
    password_reset_ttl_minutes: int = 30
    resend_api_key: str | None = None
    email_from: str = "Parecut <no-reply@parecut.app>"
    orphan_upload_ttl_seconds: int = 86_400
    orphan_upload_cleanup_interval_seconds: int = 3_600
    rate_limit_enabled: bool | None = None
    rate_limit_auth_per_minute: int = 20
    rate_limit_upload_per_minute: int = 30
    rate_limit_job_per_minute: int = 30
    trust_proxy_headers: bool = False
    frontend_dist: Path = Path("web/dist")

    model_config = SettingsConfigDict(
        env_file=".env",
        env_prefix="PARECUT_",
        extra="ignore",
    )

    def is_seed_demo_enabled(self) -> bool:
        if self.seed_demo is not None:
            return self.seed_demo
        return self.app_env != "prod"

    def is_google_oauth_enabled(self) -> bool:
        return bool(self.google_client_id and self.google_client_secret)

    def clerk_frontend_api(self) -> str | None:
        key = (self.clerk_publishable_key or "").strip()
        if not key:
            return None
        for prefix in ("pk_test_", "pk_live_"):
            if key.startswith(prefix):
                encoded = key[len(prefix) :]
                padding = "=" * (-len(encoded) % 4)
                try:
                    decoded = base64.b64decode(encoded + padding).decode("utf-8")
                except Exception:
                    return None
                domain = decoded.rstrip("$").strip().rstrip("/")
                if domain:
                    return f"https://{domain}"
        return None

    def effective_clerk_issuer(self) -> str | None:
        if self.clerk_issuer and self.clerk_issuer.strip():
            return self.clerk_issuer.strip().rstrip("/")
        return self.clerk_frontend_api()

    def effective_clerk_jwks_url(self) -> str | None:
        if self.clerk_jwks_url and self.clerk_jwks_url.strip():
            return self.clerk_jwks_url.strip()
        issuer = self.effective_clerk_issuer()
        return f"{issuer}/.well-known/jwks.json" if issuer else None

    def is_clerk_enabled(self) -> bool:
        return bool(self.clerk_publishable_key and self.effective_clerk_jwks_url())

    def paddle_price_map(self) -> dict[str, str]:
        pairs = {
            "pack_2": self.paddle_price_pack_2,
            "pack_5": self.paddle_price_pack_5,
            "pack_10": self.paddle_price_pack_10,
            "pack_25": self.paddle_price_pack_25,
            "pack_50": self.paddle_price_pack_50,
            "pack_100": self.paddle_price_pack_100,
        }
        return {k: v.strip() for k, v in pairs.items() if v and v.strip()}

    def paddle_price_id_for_pack(self, pack_id: str) -> str | None:
        return self.paddle_price_map().get(pack_id)

    def paddle_pack_id_for_price(self, price_id: str) -> str | None:
        for pack_id, pid in self.paddle_price_map().items():
            if pid == price_id:
                return pack_id
        return None

    def is_paddle_enabled(self) -> bool:
        return bool(
            self.paddle_client_token
            and self.paddle_client_token.strip()
            and self.paddle_price_map()
        )

    def is_deepseek_enabled(self) -> bool:
        return bool(self.deepseek_api_key and self.deepseek_api_key.strip())

    def is_rate_limit_enabled(self) -> bool:
        if self.rate_limit_enabled is not None:
            return self.rate_limit_enabled
        return self.app_env != "test"

    def validate_runtime(self) -> None:
        if self.app_env != "prod":
            return
        if self.secret_key == DEFAULT_DEV_SECRET or len(self.secret_key) < 32:
            raise ValueError(
                "PARECUT_SECRET_KEY must be a non-default secret of at least 32 characters in prod"
            )
        if self.storage_backend == "r2" and not all(
            (
                self.r2_bucket,
                self.r2_endpoint_url,
                self.r2_access_key_id,
                self.r2_secret_access_key,
            )
        ):
            raise ValueError(
                "R2 storage backend requires bucket, endpoint, and credentials in prod"
            )
        if self.pipeline_runner == "runpod" and not all(
            (self.runpod_api_key, self.runpod_audio_endpoint_id)
        ):
            raise ValueError(
                "Runpod pipeline runner requires API key and audio endpoint ID in prod"
            )


@lru_cache
def get_settings() -> Settings:
    return Settings()
