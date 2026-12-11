import secrets
from collections import defaultdict

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.db import get_session
from app.deps import API_KEY_PREFIX, get_current_user, hash_api_key
from app.models import (
    CreditLedger,
    Job,
    JobArtifact,
    User,
    UserApiKey,
    UserProfile,
    utcnow,
)
from app.schemas import (
    ApiKeyCreate,
    ApiKeyCreated,
    ApiKeyRead,
    LedgerRead,
    ProfileResponse,
    ProfileUpdate,
    to_job_read,
    to_profile_read,
    to_user_read,
)

router = APIRouter(prefix="/api/profile", tags=["profile"])


async def _build_response(
    session: AsyncSession, user: User, profile: UserProfile
) -> ProfileResponse:
    jobs = (
        await session.exec(
            select(Job)
            .where(Job.user_id == user.id, Job.parent_job_id.is_(None))
            .order_by(Job.created_at.desc())
            .limit(10)
        )
    ).all()
    ledger = (
        await session.exec(
            select(CreditLedger)
            .where(CreditLedger.user_id == user.id)
            .order_by(CreditLedger.created_at.desc())
            .limit(20)
        )
    ).all()

    grouped: dict[str, list[JobArtifact]] = defaultdict(list)
    if jobs:
        artifacts = (
            await session.exec(
                select(JobArtifact)
                .where(JobArtifact.job_id.in_([job.id for job in jobs]))
                .order_by(JobArtifact.created_at)
            )
        ).all()
        for artifact in artifacts:
            grouped[artifact.job_id].append(artifact)

    return ProfileResponse(
        user=to_user_read(user),
        profile=to_profile_read(profile),
        jobs=[to_job_read(job, grouped[job.id]) for job in jobs],
        ledger=[
            LedgerRead(
                id=entry.id,
                job_id=entry.job_id,
                delta_minutes=float(entry.delta_minutes),
                reason=entry.reason,
                created_at=entry.created_at,
            )
            for entry in ledger
        ],
    )


@router.get("", response_model=ProfileResponse)
async def get_profile(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ProfileResponse:
    profile = await session.get(UserProfile, user.id)
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Profile not found")
    return await _build_response(session, user, profile)


@router.patch("", response_model=ProfileResponse)
async def update_profile(
    payload: ProfileUpdate,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ProfileResponse:
    profile = await session.get(UserProfile, user.id)
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Profile not found")

    changes = payload.model_dump(exclude_unset=True)
    if "full_name" in changes:
        user.full_name = changes["full_name"].strip()
        session.add(user)
    for field in ("default_fps", "default_enhance_mix", "default_silence_pad_ms"):
        if field in changes:
            setattr(profile, field, changes[field])
    profile.updated_at = utcnow()
    session.add(profile)
    await session.commit()

    return await _build_response(session, user, profile)


@router.get("/api-keys", response_model=list[ApiKeyRead])
async def list_api_keys(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[ApiKeyRead]:
    rows = (
        await session.exec(
            select(UserApiKey)
            .where(UserApiKey.user_id == user.id, UserApiKey.revoked_at.is_(None))
            .order_by(UserApiKey.created_at.desc())
        )
    ).all()
    return [
        ApiKeyRead(
            id=row.id,
            name=row.name,
            key_prefix=row.key_prefix,
            created_at=row.created_at,
            last_used_at=row.last_used_at,
        )
        for row in rows
    ]


@router.post(
    "/api-keys",
    response_model=ApiKeyCreated,
    status_code=status.HTTP_201_CREATED,
)
async def create_api_key(
    payload: ApiKeyCreate,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ApiKeyCreated:
    raw_key = f"{API_KEY_PREFIX}{secrets.token_urlsafe(32)}"
    prefix = f"{raw_key[:18]}..."
    record = UserApiKey(
        user_id=user.id,
        name=payload.name,
        key_prefix=prefix,
        key_hash=hash_api_key(raw_key),
    )
    session.add(record)
    await session.commit()
    await session.refresh(record)
    return ApiKeyCreated(
        id=record.id,
        name=record.name,
        key_prefix=record.key_prefix,
        created_at=record.created_at,
        last_used_at=record.last_used_at,
        api_key=raw_key,
    )


@router.delete("/api-keys/{key_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_api_key(
    key_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> Response:
    record = (
        await session.exec(
            select(UserApiKey).where(
                UserApiKey.id == key_id,
                UserApiKey.user_id == user.id,
                UserApiKey.revoked_at.is_(None),
            )
        )
    ).first()
    if record is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="API key not found"
        )
    record.revoked_at = utcnow()
    session.add(record)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
