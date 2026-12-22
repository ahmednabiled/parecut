from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

SpeakerRole = Literal["presenter", "feeder", "cohost"]
TranscriptionLanguage = Literal["en", "ar"]
ArabicDialect = Literal[
    "auto",
    "msa",
    "egyptian",
    "gulf",
    "levantine",
    "maghrebi",
    "iraqi",
]
AudioFormat = Literal["mp3", "wav"]
StageName = Literal[
    "noise_reduction",
    "enhance",
    "separate_music",
    "separate_speakers",
    "transcribe",
    "rough_cut",
]


class StudioChain(BaseModel):
    enabled: bool = False
    gain_db: float = Field(default=0.0, ge=-24.0, le=24.0)
    highpass_hz: float = Field(default=75, ge=20, le=300)
    gate_enabled: bool = True
    gate_threshold_db: float = Field(default=-40.0, ge=-70, le=-10)
    gate_range_db: float = Field(default=-12.0, ge=-40, le=0)
    gate_ratio: float = Field(default=2.0, ge=1, le=10)
    body_db: float = Field(default=2.0, ge=-12, le=12)
    mud_db: float = Field(default=-2.0, ge=-12, le=6)
    presence_db: float = Field(default=1.5, ge=-12, le=12)
    deesser: float = Field(default=0.35, ge=0, le=1)
    compressor_threshold_db: float = Field(default=-18, ge=-60, le=0)
    compressor_ratio: float = Field(default=2.5, ge=1, le=20)
    compressor_attack_ms: float = Field(default=15, ge=0.1, le=200)
    compressor_release_ms: float = Field(default=150, ge=10, le=2000)
    limiter_db: float = Field(default=-1.0, ge=-12, le=0)
    loudness_lufs: float = Field(default=-16.0, ge=-30, le=-8)


class PipelineConfig(BaseModel):
    noise_reduction: bool = True
    enhance: bool = True
    dereverb: bool = True
    enhance_mix: float = Field(default=0.8, ge=0, le=1)
    studio_chain: StudioChain = Field(default_factory=StudioChain)
    separate_music: bool = True
    separate_speakers: bool = True
    transcribe: bool = True
    rough_cut: bool = True
    transcription_languages: list[TranscriptionLanguage] = Field(
        default_factory=lambda: ["en"]
    )
    arabic_dialect: ArabicDialect = "auto"
    audio_format: AudioFormat = "mp3"

    @field_validator("transcription_languages")
    @classmethod
    def _at_least_one_language(
        cls, value: list[TranscriptionLanguage]
    ) -> list[TranscriptionLanguage]:
        if not value:
            raise ValueError("select at least one transcription language")
        return list(dict.fromkeys(value))

    @model_validator(mode="after")
    def _rough_cut_requires_transcribe(self) -> "PipelineConfig":
        if self.rough_cut and not self.transcribe:
            raise ValueError("rough_cut requires transcribe")
        return self


class StageState(BaseModel):
    status: Literal["pending", "running", "completed", "skipped", "failed"] = "pending"
    percent: int = 0
    started_at: datetime | None = None
    completed_at: datetime | None = None


class JobEvent(BaseModel):
    type: Literal[
        "snapshot",
        "job.status",
        "stage.started",
        "stage.progress",
        "stage.completed",
        "job.completed",
        "job.failed",
    ]
    job_id: str
    stage: str | None = None
    percent: int | None = None
    message: str | None = None
    at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class TranscriptWord(BaseModel):
    start: float
    end: float
    text: str


class TranscriptSegment(BaseModel):
    speaker: str
    start: float
    end: float
    text: str
    words: list[TranscriptWord] = Field(default_factory=list)


class Transcript(BaseModel):
    speakers: list[str]
    segments: list[TranscriptSegment]


class CutRange(BaseModel):
    start: float
    end: float
    action: Literal["keep", "remove"]
    reason: str
    speaker: str | None = None
    text: str | None = None


class RoughCutMeta(BaseModel):
    source_filename: str
    duration_seconds: float
    fps: str
    sample_rate: int | None = None
    estimated_duration_seconds: float
