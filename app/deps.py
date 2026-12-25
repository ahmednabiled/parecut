import hashlib
from datetime import timedelta

from fastapi import Depends, HTTPException, Request, status
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.clerk_auth import authenticate_clerk_request, authenticate_clerk_user_id
from app.config import Settings
from app.db import get_session
from app.models import User, UserApiKey, utcnow
from app.security import decode_session_token

API_KEY_PREFIX = "parecut_sk_"
_API_KEY_TOUCH_INTERVAL = timedelta(seconds=60)


def hash_api_key(raw_key: str) -> str:
    return hashlib.sha256(raw_key.encode("utf-8")).hexdigest()


def _extract_api_key(request: Request) -> str | None:
    auth = request.headers.get("authorization") or ""
    if auth.lower().startswith("bearer "):
        token = auth[7:].strip()
        if token.startswith(API_KEY_PREFIX):
            return token
    header_key = (request.headers.get("x-api-key") or "").strip()
    if header_key.startswith(API_KEY_PREFIX):
        return header_key
    return None


async def authenticate_api_key_request(
    request: Request,
    session: AsyncSession,
) -> User | None:
    raw_key = _extract_api_key(request)
    if not raw_key:
        return None
    key_hash = hash_api_key(raw_key)
    record = (
        await session.exec(
            select(UserApiKey).where(
                UserApiKey.key_hash == key_hash,
                UserApiKey.revoked_at.is_(None),
            )
        )
    ).first()
    if record is None:
        return None
    user = await session.get(User, record.user_id)
    if user is None or not user.is_active:
        return None
    now = utcnow()
    last_used = record.last_used_at
    if last_used is not None and last_used.tzinfo is None:
        last_used = last_used.replace(tzinfo=now.tzinfo)
    if last_used is None or (now - last_used) >= _API_KEY_TOUCH_INTERVAL:
        record.last_used_at = now
        session.add(record)
        await session.commit()
    return user


def get_settings_dep(request: Request) -> Settings:
    return request.app.state.settings


async def get_current_user(
    request: Request,
    session: AsyncSession = Depends(get_session),
    settings: Settings = Depends(get_settings_dep),
) -> User:
    api_user = await authenticate_api_key_request(request, session)
    if api_user is not None:
        return api_user

    clerk_user = await authenticate_clerk_request(request, session, settings)
    if clerk_user is not None:
        return clerk_user

    token = request.cookies.get(settings.session_cookie)
    user_id = decode_session_token(token, settings) if token else None
    if not user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")

    user = await session.get(User, user_id)
    if user is None or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")
    return user


async def get_current_user_id(
    request: Request,
    settings: Settings = Depends(get_settings_dep),
) -> str:
    """Authenticate with a short-lived session.

    Used by media endpoints that keep the response open for a long time; they
    must not pin a pooled connection while streaming from object storage.
    """
    if _extract_api_key(request):
        async with request.app.state.sessionmaker() as session:
            api_user = await authenticate_api_key_request(request, session)
            if api_user is not None:
                return api_user.id

    if settings.is_clerk_enabled():
        clerk_user_id = await authenticate_clerk_user_id(request, settings)
        if clerk_user_id is not None:
            return clerk_user_id

    token = request.cookies.get(settings.session_cookie)
    user_id = decode_session_token(token, settings) if token else None
    if not user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")

    async with request.app.state.sessionmaker() as session:
        user = await session.get(User, user_id)
        if user is None or not user.is_active:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated"
            )
    return user_id


async def get_current_user_optional(
    request: Request,
    session: AsyncSession = Depends(get_session),
    settings: Settings = Depends(get_settings_dep),
) -> User | None:
    api_user = await authenticate_api_key_request(request, session)
    if api_user is not None:
        return api_user

    clerk_user = await authenticate_clerk_request(request, session, settings)
    if clerk_user is not None:
        return clerk_user

    token = request.cookies.get(settings.session_cookie)
    user_id = decode_session_token(token, settings) if token else None
    if not user_id:
        return None
    user = await session.get(User, user_id)
    return user if user is not None and user.is_active else None
