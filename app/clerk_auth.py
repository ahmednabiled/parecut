import asyncio
import logging
import time
from dataclasses import dataclass
from decimal import Decimal

import httpx
import jwt
from fastapi import Request
from sqlalchemy.exc import IntegrityError
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.config import Settings
from app.models import User, UserProfile
from app.services.credits import add_ledger_entry

logger = logging.getLogger(__name__)

_JWKS_CLIENTS: dict[str, jwt.PyJWKClient] = {}
_CLERK_USER_ID_CACHE: dict[tuple[str, str], tuple[str, float]] = {}
_CLERK_USER_ID_CACHE_TTL_SECONDS = 60.0
_CLERK_USER_ID_CACHE_LIMIT = 512


@dataclass(frozen=True)
class ClerkClaims:
    sub: str
    email: str | None = None
    full_name: str | None = None
    avatar_url: str | None = None


def _jwks_client(jwks_url: str) -> jwt.PyJWKClient:
    client = _JWKS_CLIENTS.get(jwks_url)
    if client is None:
        client = jwt.PyJWKClient(jwks_url, cache_jwk_set=True, lifespan=3600)
        _JWKS_CLIENTS[jwks_url] = client
    return client


def _cache_clerk_user_id(issuer: str, sub: str, user_id: str) -> None:
    key = (issuer, sub)
    _CLERK_USER_ID_CACHE[key] = (
        user_id,
        time.monotonic() + _CLERK_USER_ID_CACHE_TTL_SECONDS,
    )
    while len(_CLERK_USER_ID_CACHE) > _CLERK_USER_ID_CACHE_LIMIT:
        _CLERK_USER_ID_CACHE.pop(next(iter(_CLERK_USER_ID_CACHE)))


def _lookup_cached_clerk_user_id(issuer: str, sub: str) -> str | None:
    entry = _CLERK_USER_ID_CACHE.get((issuer, sub))
    if entry is None:
        return None
    user_id, expires_at = entry
    if time.monotonic() >= expires_at:
        _CLERK_USER_ID_CACHE.pop((issuer, sub), None)
        return None
    return user_id


def extract_clerk_token(request: Request) -> str | None:
    auth_header = request.headers.get("authorization", "")
    if auth_header.lower().startswith("bearer "):
        token = auth_header[7:].strip()
        if token:
            return token
    cookie_token = request.cookies.get("__session")
    if cookie_token:
        return cookie_token.strip() or None
    return None


def verify_clerk_token(token: str, settings: Settings) -> ClerkClaims | None:
    jwks_url = settings.effective_clerk_jwks_url()
    issuer = settings.effective_clerk_issuer()
    if not jwks_url or not issuer:
        return None
    try:
        signing_key = _jwks_client(jwks_url).get_signing_key_from_jwt(token)
        payload = jwt.decode(
            token,
            signing_key.key,
            algorithms=["RS256"],
            issuer=issuer,
            options={"verify_aud": False},
            leeway=10,
        )
    except Exception:
        return None

    sub = payload.get("sub")
    if not isinstance(sub, str) or not sub.strip():
        return None

    email = payload.get("email")
    full_name = payload.get("name") or payload.get("full_name")
    avatar_url = payload.get("image_url") or payload.get("picture")
    return ClerkClaims(
        sub=sub.strip(),
        email=email.strip().lower() if isinstance(email, str) and email.strip() else None,
        full_name=(
            full_name.strip()
            if isinstance(full_name, str) and full_name.strip()
            else None
        ),
        avatar_url=(
            avatar_url.strip()
            if isinstance(avatar_url, str) and avatar_url.strip()
            else None
        ),
    )


async def _fetch_clerk_user_profile(
    clerk_user_id: str, settings: Settings
) -> tuple[str | None, str | None, str | None]:
    if not settings.clerk_secret_key:
        return None, None, None
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            res = await client.get(
                f"https://api.clerk.com/v1/users/{clerk_user_id}",
                headers={"Authorization": f"Bearer {settings.clerk_secret_key}"},
            )
            if res.status_code != 200:
                return None, None, None
            data = res.json()
    except Exception:
        logger.warning("Could not fetch Clerk user profile for %s", clerk_user_id)
        return None, None, None

    email: str | None = None
    primary_id = data.get("primary_email_address_id")
    for entry in data.get("email_addresses") or []:
        if not isinstance(entry, dict):
            continue
        addr = entry.get("email_address")
        if not isinstance(addr, str) or not addr.strip():
            continue
        if primary_id and entry.get("id") == primary_id:
            email = addr.strip().lower()
            break
        if email is None:
            email = addr.strip().lower()

    first = str(data.get("first_name") or "").strip()
    last = str(data.get("last_name") or "").strip()
    full_name = " ".join(part for part in (first, last) if part) or None
    image_url = data.get("image_url")
    avatar = image_url.strip() if isinstance(image_url, str) and image_url.strip() else None
    return email, full_name, avatar


async def resolve_clerk_user(
    session: AsyncSession,
    claims: ClerkClaims,
    settings: Settings,
) -> User | None:
    user = (
        await session.exec(
            select(User).where(
                User.oauth_provider == "clerk",
                User.oauth_sub == claims.sub,
            )
        )
    ).first()
    if user is not None:
        if not user.is_active:
            return None
        changed = False
        if claims.email and user.email.endswith("@clerk.parecut.local"):
            conflict = (
                await session.exec(select(User).where(User.email == claims.email))
            ).first()
            if conflict is None:
                user.email = claims.email
                changed = True
        if claims.full_name and (
            not user.full_name or user.full_name.startswith("user_")
        ):
            user.full_name = claims.full_name[:120]
            changed = True
        if claims.avatar_url and not user.avatar_url:
            user.avatar_url = claims.avatar_url
            changed = True
        if changed:
            session.add(user)
            await session.commit()
        return user

    email = claims.email
    full_name = claims.full_name
    avatar_url = claims.avatar_url
    if not email or not full_name:
        api_email, api_name, api_avatar = await _fetch_clerk_user_profile(
            claims.sub, settings
        )
        email = email or api_email
        full_name = full_name or api_name
        avatar_url = avatar_url or api_avatar

    normalized_email = (email or f"{claims.sub}@clerk.parecut.local").strip().lower()
    display_name = (
        full_name or normalized_email.split("@", 1)[0] or "Parecut User"
    )[:120]

    existing_by_email = (
        await session.exec(select(User).where(User.email == normalized_email))
    ).first()
    if existing_by_email is not None:
        if not existing_by_email.is_active:
            return None
        existing_by_email.oauth_provider = "clerk"
        existing_by_email.oauth_sub = claims.sub
        if avatar_url and not existing_by_email.avatar_url:
            existing_by_email.avatar_url = avatar_url
        session.add(existing_by_email)
        await session.commit()
        return existing_by_email

    user = User(
        email=normalized_email,
        hashed_password=None,
        oauth_provider="clerk",
        oauth_sub=claims.sub,
        full_name=display_name,
        avatar_url=avatar_url,
    )
    try:
        session.add(user)
        await session.flush()

        profile = UserProfile(user_id=user.id, credit_balance_minutes=Decimal("0"))
        session.add(profile)
        await session.flush()
        await add_ledger_entry(
            session,
            profile,
            delta=settings.signup_bonus_minutes,
            reason="signup_bonus",
        )
        await session.commit()
        return user
    except IntegrityError:
        await session.rollback()
        existing = (
            await session.exec(
                select(User).where(
                    User.oauth_provider == "clerk",
                    User.oauth_sub == claims.sub,
                )
            )
        ).first()
        if existing is not None and existing.is_active:
            return existing
        return None


async def authenticate_clerk_request(
    request: Request,
    session: AsyncSession,
    settings: Settings,
) -> User | None:
    if not settings.is_clerk_enabled():
        return None
    token = extract_clerk_token(request)
    if not token:
        return None
    claims = await asyncio.to_thread(verify_clerk_token, token, settings)
    if claims is None:
        return None
    user = await resolve_clerk_user(session, claims, settings)
    if user is not None:
        issuer = settings.effective_clerk_issuer() or ""
        _cache_clerk_user_id(issuer, claims.sub, user.id)
    return user


async def authenticate_clerk_user_id(
    request: Request,
    settings: Settings,
) -> str | None:
    """Resolve a Clerk-authenticated user_id without a DB hit when cached."""
    if not settings.is_clerk_enabled():
        return None
    token = extract_clerk_token(request)
    if not token:
        return None
    claims = await asyncio.to_thread(verify_clerk_token, token, settings)
    if claims is None:
        return None
    issuer = settings.effective_clerk_issuer() or ""
    cached_id = _lookup_cached_clerk_user_id(issuer, claims.sub)
    if cached_id is not None:
        return cached_id
    async with request.app.state.sessionmaker() as session:
        user = await resolve_clerk_user(session, claims, settings)
        if user is None:
            return None
        _cache_clerk_user_id(issuer, claims.sub, user.id)
        return user.id
