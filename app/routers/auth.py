import hmac
from decimal import Decimal
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import RedirectResponse
from sqlalchemy.exc import IntegrityError
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.config import Settings
from app.db import get_session
from app.deps import get_current_user, get_settings_dep
from app.models import User, UserProfile
from app.ratelimit import rate_limit
from app.schemas import (
    AuthConfigResponse,
    ChangePasswordRequest,
    ForgotPasswordRequest,
    LoginRequest,
    RegisterRequest,
    ResetPasswordRequest,
    SessionUser,
    to_profile_read,
    to_user_read,
)
from app.security import (
    clear_session_cookie,
    create_oauth_state,
    create_password_reset_token,
    create_session_token,
    decode_oauth_state,
    decode_password_reset_token,
    hash_password,
    password_fingerprint,
    sanitize_next_path,
    set_session_cookie,
    verify_password,
)
from app.services.credits import add_ledger_entry
from app.services.email import EmailSender, get_email_sender

router = APIRouter(prefix="/api/auth", tags=["auth"])

OAUTH_STATE_COOKIE = "parecut_oauth_state"


async def _exchange_google_code(
    code: str, redirect_uri: str, settings: Settings
) -> dict:
    async with httpx.AsyncClient(timeout=15.0) as client:
        token_res = await client.post(
            "https://oauth2.googleapis.com/token",
            data={
                "code": code,
                "client_id": settings.google_client_id or "",
                "client_secret": settings.google_client_secret or "",
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
            },
        )
        token_res.raise_for_status()
        access_token = token_res.json().get("access_token")
        if not access_token:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Google authentication failed",
            )
        info_res = await client.get(
            "https://openidconnect.googleapis.com/v1/userinfo",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        info_res.raise_for_status()
        return info_res.json()


@router.get("/config", response_model=AuthConfigResponse)
async def auth_config(
    settings: Settings = Depends(get_settings_dep),
) -> AuthConfigResponse:
    return AuthConfigResponse(
        demo_enabled=settings.is_seed_demo_enabled(),
        google_enabled=settings.is_google_oauth_enabled(),
        clerk_enabled=settings.is_clerk_enabled(),
        clerk_publishable_key=(
            settings.clerk_publishable_key if settings.is_clerk_enabled() else None
        ),
    )


@router.post(
    "/register",
    response_model=SessionUser,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit("auth"))],
)
async def register(
    payload: RegisterRequest,
    response: Response,
    session: AsyncSession = Depends(get_session),
    settings: Settings = Depends(get_settings_dep),
) -> SessionUser:
    email = payload.email.strip().lower()
    existing = (await session.exec(select(User).where(User.email == email))).first()
    if existing is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email already registered")

    user = User(
        email=email,
        hashed_password=hash_password(payload.password),
        full_name=payload.full_name.strip(),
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
    except IntegrityError as exc:
        await session.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="Email already registered"
        ) from exc

    set_session_cookie(response, create_session_token(user.id, settings), settings)
    return SessionUser(user=to_user_read(user), profile=to_profile_read(profile))


@router.post(
    "/login",
    response_model=SessionUser,
    dependencies=[Depends(rate_limit("auth"))],
)
async def login(
    payload: LoginRequest,
    response: Response,
    session: AsyncSession = Depends(get_session),
    settings: Settings = Depends(get_settings_dep),
) -> SessionUser:
    email = payload.email.strip().lower()
    user = (await session.exec(select(User).where(User.email == email))).first()
    if (
        user is None
        or not user.is_active
        or not user.hashed_password
        or not verify_password(payload.password, user.hashed_password)
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )

    profile = await session.get(UserProfile, user.id)
    if profile is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )

    set_session_cookie(response, create_session_token(user.id, settings), settings)
    return SessionUser(user=to_user_read(user), profile=to_profile_read(profile))


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    response: Response,
    settings: Settings = Depends(get_settings_dep),
) -> None:
    clear_session_cookie(response, settings)


@router.get("/me", response_model=SessionUser)
async def me(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> SessionUser:
    profile = await session.get(UserProfile, user.id)
    if profile is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")
    return SessionUser(user=to_user_read(user), profile=to_profile_read(profile))


@router.post(
    "/forgot-password",
    dependencies=[Depends(rate_limit("auth"))],
)
async def forgot_password(
    payload: ForgotPasswordRequest,
    session: AsyncSession = Depends(get_session),
    settings: Settings = Depends(get_settings_dep),
    email_sender: EmailSender = Depends(get_email_sender),
) -> dict[str, str]:
    email = payload.email.strip().lower()
    user = (await session.exec(select(User).where(User.email == email))).first()
    if user is not None and user.is_active:
        token = create_password_reset_token(user.id, user.hashed_password, settings)
        base = settings.public_base_url.rstrip("/")
        reset_url = f"{base}/reset-password?{urlencode({'token': token})}"
        await email_sender.send_password_reset(user.email, reset_url)
    return {
        "detail": "If an account exists for that email, a password reset link has been sent."
    }


@router.post(
    "/reset-password",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(rate_limit("auth"))],
)
async def reset_password(
    payload: ResetPasswordRequest,
    session: AsyncSession = Depends(get_session),
    settings: Settings = Depends(get_settings_dep),
) -> None:
    decoded = decode_password_reset_token(payload.token, settings)
    if decoded is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired password reset token",
        )
    user_id, expected_fp = decoded
    user = await session.get(User, user_id)
    if (
        user is None
        or not user.is_active
        or password_fingerprint(user.hashed_password) != expected_fp
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired password reset token",
        )

    user.hashed_password = hash_password(payload.new_password)
    session.add(user)
    await session.commit()


@router.post(
    "/change-password",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(rate_limit("auth"))],
)
async def change_password(
    payload: ChangePasswordRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> None:
    if not user.hashed_password or not verify_password(
        payload.current_password, user.hashed_password
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect",
        )
    user.hashed_password = hash_password(payload.new_password)
    session.add(user)
    await session.commit()


@router.get("/google/start")
async def google_start(
    next: str = Query(default="/"),
    settings: Settings = Depends(get_settings_dep),
) -> RedirectResponse:
    if not settings.is_google_oauth_enabled():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google sign-in is not configured",
        )
    state = create_oauth_state(sanitize_next_path(next), settings)
    redirect_uri = f"{settings.public_base_url.rstrip('/')}/api/auth/google/callback"
    params = urlencode(
        {
            "client_id": settings.google_client_id or "",
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": "openid email profile",
            "state": state,
            "prompt": "select_account",
        }
    )
    response = RedirectResponse(
        url=f"https://accounts.google.com/o/oauth2/v2/auth?{params}",
        status_code=status.HTTP_302_FOUND,
    )
    response.set_cookie(
        key=OAUTH_STATE_COOKIE,
        value=state,
        httponly=True,
        samesite="lax",
        secure=settings.app_env == "prod",
        max_age=600,
        path="/",
    )
    return response


@router.get("/google/callback")
async def google_callback(
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    session: AsyncSession = Depends(get_session),
    settings: Settings = Depends(get_settings_dep),
) -> RedirectResponse:
    if not settings.is_google_oauth_enabled():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google sign-in is not configured",
        )
    if error:
        return RedirectResponse(
            url="/login?error=oauth_denied",
            status_code=status.HTTP_302_FOUND,
        )
    cookie_state = request.cookies.get(OAUTH_STATE_COOKIE)
    if (
        not code
        or not state
        or not cookie_state
        or not hmac.compare_digest(state, cookie_state)
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid OAuth state",
        )
    next_path = decode_oauth_state(state, settings)
    if next_path is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid OAuth state",
        )

    redirect_uri = f"{settings.public_base_url.rstrip('/')}/api/auth/google/callback"
    try:
        userinfo = await _exchange_google_code(code, redirect_uri, settings)
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Google authentication failed",
        ) from exc

    sub = userinfo.get("sub")
    raw_email = userinfo.get("email")
    email_verified = userinfo.get("email_verified")
    if not sub or not raw_email or not email_verified:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Google account email must be verified",
        )

    email = str(raw_email).strip().lower()
    full_name = str(userinfo.get("name") or email.split("@", 1)[0]).strip()[:120] or "User"
    avatar_url = userinfo.get("picture")

    user = (
        await session.exec(
            select(User).where(
                User.oauth_provider == "google",
                User.oauth_sub == str(sub),
            )
        )
    ).first()
    if user is None:
        user = (await session.exec(select(User).where(User.email == email))).first()
        if user is not None:
            user.oauth_provider = "google"
            user.oauth_sub = str(sub)
            if avatar_url and not user.avatar_url:
                user.avatar_url = str(avatar_url)
            session.add(user)
            await session.commit()

    if user is None:
        user = User(
            email=email,
            hashed_password=None,
            oauth_provider="google",
            oauth_sub=str(sub),
            full_name=full_name,
            avatar_url=str(avatar_url) if avatar_url else None,
        )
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

    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Account is inactive",
        )

    response = RedirectResponse(url=next_path, status_code=status.HTTP_302_FOUND)
    set_session_cookie(response, create_session_token(user.id, settings), settings)
    response.delete_cookie(
        key=OAUTH_STATE_COOKIE,
        path="/",
        httponly=True,
        samesite="lax",
        secure=settings.app_env == "prod",
    )
    return response
