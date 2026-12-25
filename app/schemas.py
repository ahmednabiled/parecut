from datetime import datetime
from typing import Literal

from pydantic import BaseModel, EmailStr, Field, field_validator

from parecut_engine.schemas import (
    ArabicDialect,
    AudioFormat,
    PipelineConfig,
    SpeakerRole,
    StageState,
    StudioChain,
    TranscriptionLanguage,
)

FPS = Literal["24", "25", "29.97", "30", "50", "60"]


class UserRead(BaseModel):
    id: str
    email: str
    full_name: str
    avatar_url: str | None = None
    has_password: bool = True
    oauth_provider: str | None = None
    created_at: datetime


class AuthConfigResponse(BaseModel):
    demo_enabled: bool
    google_enabled: bool
    clerk_enabled: bool = False
    clerk_publishable_key: str | None = None


class ForgotPasswordRequest(BaseModel):
    email: EmailStr


class ResetPasswordRequest(BaseModel):
    token: str = Field(min_length=1, max_length=2048)
    new_password: str = Field(min_length=8, max_length=256)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=8, max_length=256)


class TopUpPackRead(BaseModel):
    id: str
    label: str
    price_usd: int
    credits: int
    bonus_percent: int


class CheckoutRequest(BaseModel):
    pack_id: str = Field(min_length=1, max_length=64)


class CheckoutResponse(BaseModel):
    status: str
    pack_id: str
    message: str
    provider: str | None = None
    environment: str | None = None
    client_token: str | None = None
    price_id: str | None = None
    customer_email: str | None = None
    custom_data: dict[str, str] | None = None


class ProfileRead(BaseModel):
    credit_balance_minutes: float
    default_fps: str
    default_enhance_mix: int
    default_silence_pad_ms: int


class SessionUser(BaseModel):
    user: UserRead
    profile: ProfileRead


class ArtifactRead(BaseModel):
    id: str
    kind: str
    label: str
    format: str
    size_bytes: int
    download_url: str
    content_url: str
    peaks_url: str


class JobRead(BaseModel):
    id: str
    parent_job_id: str | None = None
    effect: str | None = None
    status: str
    source_filename: str
    source_url: str
    source_peaks_url: str
    source_artifact_id: str | None = None
    duration_seconds: float | None = None
    sample_rate: int | None = None
    fps: str
    pipeline_config: PipelineConfig
    speaker_roles: dict[str, SpeakerRole]
    stage_states: dict[str, StageState]
    error_code: str | None = None
    warnings: list[dict[str, object]] = Field(default_factory=list)
    created_at: datetime
    started_at: datetime | None = None
    completed_at: datetime | None = None
    artifacts: list[ArtifactRead] = Field(default_factory=list)


class LedgerRead(BaseModel):
    id: str
    job_id: str | None = None
    delta_minutes: float
    reason: str
    created_at: datetime


class ProfileResponse(BaseModel):
    user: UserRead
    profile: ProfileRead
    jobs: list[JobRead]
    ledger: list[LedgerRead]


class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=256)
    full_name: str = Field(min_length=1, max_length=120)

    @field_validator("full_name")
    @classmethod
    def _non_blank_name(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("full_name must not be blank")
        return stripped


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(max_length=256)


EffectName = Literal[
    "noise_reduction",
    "enhance",
    "separate_music",
    "separate_speakers",
    "transcribe",
]


class JobCreate(BaseModel):
    upload_key: str = Field(min_length=1, max_length=512)
    source_filename: str = Field(min_length=1, max_length=255)
    fps: FPS = "25"
    pipeline: PipelineConfig = Field(default_factory=PipelineConfig)
    draft: bool = False

    @field_validator("source_filename")
    @classmethod
    def _non_blank_filename(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("source_filename must not be blank")
        return stripped


class JobUpdate(BaseModel):
    source_filename: str = Field(min_length=1, max_length=255)

    @field_validator("source_filename")
    @classmethod
    def _non_blank_filename(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("source_filename must not be blank")
        return stripped


class EffectCreate(BaseModel):
    effect: EffectName
    enhance_mix: float | None = Field(default=None, ge=0, le=1)
    dereverb: bool | None = None
    studio: StudioChain | None = None
    languages: list[TranscriptionLanguage] | None = None
    arabic_dialect: ArabicDialect | None = None
    audio_format: AudioFormat | None = None
    source_artifact_id: str | None = None


class SpeakerRolesUpdate(BaseModel):
    roles: dict[str, SpeakerRole]


class TranscriptCueEdit(BaseModel):
    start: float = Field(ge=0)
    end: float = Field(ge=0)
    text: str = Field(max_length=2000)


class TranscriptUpdate(BaseModel):
    edits: list[TranscriptCueEdit] = Field(min_length=1, max_length=500)


class MergedTrackCreate(BaseModel):
    upload_key: str = Field(min_length=1, max_length=512)
    label: str = Field(default="Merged Audio", min_length=1, max_length=120)
    format: AudioFormat = "wav"

    @field_validator("label")
    @classmethod
    def _non_blank_label(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("label must not be blank")
        return stripped


class ProfileUpdate(BaseModel):
    full_name: str | None = Field(default=None, min_length=1, max_length=120)
    default_fps: str | None = Field(default=None, pattern=r"^(24|25|29\.97|30|50|60)$")
    default_enhance_mix: int | None = Field(default=None, ge=0, le=100)
    default_silence_pad_ms: int | None = Field(default=None, ge=0, le=2000)

    @field_validator("full_name")
    @classmethod
    def _non_blank_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not stripped:
            raise ValueError("full_name must not be blank")
        return stripped


class ApiKeyCreate(BaseModel):
    name: str = Field(default="MCP Client", min_length=1, max_length=80)

    @field_validator("name")
    @classmethod
    def _non_blank_key_name(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("name must not be blank")
        return stripped


class ApiKeyRead(BaseModel):
    id: str
    name: str
    key_prefix: str
    created_at: datetime
    last_used_at: datetime | None = None


class ApiKeyCreated(ApiKeyRead):
    api_key: str


def to_user_read(user) -> UserRead:
    return UserRead(
        id=user.id,
        email=user.email,
        full_name=user.full_name,
        avatar_url=user.avatar_url,
        has_password=bool(user.hashed_password),
        oauth_provider=user.oauth_provider,
        created_at=user.created_at,
    )


def to_profile_read(profile) -> ProfileRead:
    return ProfileRead(
        credit_balance_minutes=float(profile.credit_balance_minutes),
        default_fps=profile.default_fps,
        default_enhance_mix=profile.default_enhance_mix,
        default_silence_pad_ms=profile.default_silence_pad_ms,
    )


def _extract_job_warnings(stage_states: dict | None) -> list[dict[str, object]]:
    if not isinstance(stage_states, dict):
        return []
    warnings: list[dict[str, object]] = []
    for state in stage_states.values():
        if not isinstance(state, dict):
            continue
        raw = state.get("warnings")
        if isinstance(raw, list):
            for entry in raw:
                if isinstance(entry, dict):
                    warnings.append(entry)
    return warnings


def to_artifact_read(job_id: str, artifact) -> ArtifactRead:
    return ArtifactRead(
        id=artifact.id,
        kind=artifact.kind,
        label=artifact.label,
        format=artifact.format,
        size_bytes=artifact.size_bytes,
        download_url=f"/api/jobs/{job_id}/artifacts/{artifact.id}/download",
        content_url=f"/api/jobs/{job_id}/artifacts/{artifact.id}/content",
        peaks_url=f"/api/jobs/{job_id}/artifacts/{artifact.id}/peaks",
    )


def to_job_read(job, artifacts=()) -> JobRead:
    return JobRead(
        id=job.id,
        parent_job_id=job.parent_job_id,
        effect=job.effect,
        status=job.status,
        source_filename=job.source_filename,
        source_url=f"/api/jobs/{job.id}/source",
        source_peaks_url=f"/api/jobs/{job.id}/source/peaks",
        source_artifact_id=job.source_artifact_id,
        duration_seconds=job.duration_seconds,
        sample_rate=job.sample_rate,
        fps=job.fps,
        pipeline_config=PipelineConfig.model_validate(job.pipeline_config),
        speaker_roles=job.speaker_roles,
        stage_states=job.stage_states,
        error_code=job.error_code,
        warnings=_extract_job_warnings(job.stage_states),
        created_at=job.created_at,
        started_at=job.started_at,
        completed_at=job.completed_at,
        artifacts=[to_artifact_read(job.id, artifact) for artifact in artifacts],
    )
