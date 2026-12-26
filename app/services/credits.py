import math
from decimal import Decimal

from sqlalchemy import update
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.models import CreditLedger, Job, UserProfile, utcnow
from parecut_engine.schemas import PipelineConfig


def ceil_minutes(duration_seconds: float | None) -> int:
    if duration_seconds is None or duration_seconds <= 0:
        return 1
    return max(1, math.ceil(duration_seconds / 60))


def reserve_minutes(duration_seconds: float | None) -> Decimal:
    return Decimal(ceil_minutes(duration_seconds))


def calculate_job_credits(
    duration_seconds: float | None, config: PipelineConfig
) -> Decimal:
    per_minute = 0
    if config.noise_reduction:
        per_minute += 1
    if config.enhance:
        per_minute += 4 if config.dereverb else 3
    if config.separate_music:
        per_minute += 2
    if config.separate_speakers:
        per_minute += 2
    if config.transcribe:
        per_minute += 3 if len(config.transcription_languages) > 1 else 2
    if per_minute == 0:
        return Decimal("0")
    return Decimal(per_minute * ceil_minutes(duration_seconds))


async def refund_amount_for_job(session: AsyncSession, job: Job) -> Decimal:
    reserve_entry = (
        await session.exec(
            select(CreditLedger).where(
                CreditLedger.job_id == job.id,
                CreditLedger.reason == "job_reserve",
            )
        )
    ).first()
    if reserve_entry is not None:
        return max(Decimal("0"), -Decimal(reserve_entry.delta_minutes))
    config = PipelineConfig.model_validate(job.pipeline_config or {})
    return calculate_job_credits(job.duration_seconds, config)


async def add_ledger_entry(
    session: AsyncSession,
    profile: UserProfile,
    *,
    delta: Decimal,
    reason: str,
    job_id: str | None = None,
    gpu_seconds_internal: float | None = None,
) -> CreditLedger:
    now = utcnow()
    entry = CreditLedger(
        user_id=profile.user_id,
        job_id=job_id,
        delta_minutes=delta,
        reason=reason,
        gpu_seconds_internal=gpu_seconds_internal,
    )
    session.add(entry)
    if delta != 0:
        # Flush any newly inserted UserProfile before executing atomic SQL increment.
        await session.flush()
        await session.exec(
            update(UserProfile)
            .where(UserProfile.user_id == profile.user_id)
            .values(
                credit_balance_minutes=UserProfile.credit_balance_minutes + delta,
                updated_at=now,
            )
        )
        await session.refresh(profile)
    else:
        await session.flush()
    return entry


async def reserve_credits(
    session: AsyncSession,
    user_id: str,
    *,
    minutes: Decimal,
    job_id: str,
) -> tuple[bool, Decimal | None]:
    """Atomically deduct `minutes` if the user has sufficient balance.

    Returns (True, None) on success, or (False, available_minutes) when
    insufficient (or (False, None) if the profile does not exist).
    """
    result = await session.exec(
        update(UserProfile)
        .where(
            UserProfile.user_id == user_id,
            UserProfile.credit_balance_minutes >= minutes,
        )
        .values(
            credit_balance_minutes=UserProfile.credit_balance_minutes - minutes,
            updated_at=utcnow(),
        )
    )
    if (result.rowcount or 0) == 1:
        session.add(
            CreditLedger(
                user_id=user_id,
                job_id=job_id,
                delta_minutes=-minutes,
                reason="job_reserve",
            )
        )
        await session.flush()
        return True, None

    profile = await session.get(UserProfile, user_id)
    if profile is None:
        return False, None
    return False, Decimal(profile.credit_balance_minutes or 0)
