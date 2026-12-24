import array
import io
import json
import logging
import math
import os
import subprocess
import tempfile
import wave
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

import httpx

from app.renderers import build_cut_plan, render_rough_cut_md, render_transcript
from app.services.stages import enabled_stages
from parecut_engine.schemas import (
    PipelineConfig,
    RoughCutMeta,
    SpeakerRole,
    StudioChain,
    Transcript,
    TranscriptSegment,
    TranscriptWord,
)

logger = logging.getLogger("parecut.worker")

MIME_TYPES = {
    "wav": "audio/wav",
    "mp3": "audio/mpeg",
    "md": "text/markdown",
    "srt": "application/x-subrip",
    "vtt": "text/vtt",
    "json": "application/json",
}

AUDIO_ARTIFACT_KINDS = {
    "cleaned_audio",
    "enhanced_audio",
    "stem_music",
    "stem_dialogue",
    "stem_speaker",
}

Denoiser = Callable[[Path, Path], None]
Dereverber = Callable[[Path, Path], None]
Enhancer = Callable[[Path, Path, float], None]
StudioPolisher = Callable[[Path, Path, StudioChain], None]
Transcriber = Callable[[Path, str], Transcript]
Diarizer = Callable[[Path], list["SpeakerTurn"]]
Separator = Callable[[Path, Path], tuple[bytes, bytes]]

NEMOTRON_PYTHON = "/opt/nemotron/bin/python"
NEMOTRON_SCRIPT = "/opt/nemotron/diarize.py"
DEREVERB_PYTHON = "/opt/dereverb/bin/python"
DEREVERB_SCRIPT = "/opt/dereverb/dereverb.py"
DEREVERB_TIMEOUT_SECONDS = 600
SIDON_MODEL_DIR = Path(os.getenv("PARECUT_SIDON_DIR", "/opt/sidon"))
SIDON_SAMPLE_RATE_IN = 16000
SIDON_SAMPLE_RATE_OUT = 48000
SIDON_CHUNK_SECONDS = 30
SIDON_TAIL_PAD_SAMPLES = 24000
SIDON_FRAME_SAMPLES_OUT = 960
CONDENSER_LOUDNESS_LUFS = -15.5
CONDENSER_TRUE_PEAK_DB = -1.5
CONDENSER_LRA = 9.0

_MODEL = None
_STATE = None
_SIDON_MODELS: dict[str, tuple[Any, Any, Any]] = {}
_WHISPER_MODEL = None
_RAW_WHISPER_MODELS: dict[str, Any] = {}
_ARABIC_WHISPER_MODEL = os.getenv(
    "PARECUT_ARABIC_WHISPER_MODEL", "/opt/whisper-ar-dialectal"
)
_ALIGN_MODELS: dict[str, tuple[Any, Any]] = {}
_DEMUCS_MODEL = None
_DEVICE_LOG: set[str] = set()
_CUDA_OK: bool | None = None


def _cuda_usable() -> bool:
    """Probe CUDA with a real allocation, not just torch.cuda.is_available().

    A host can report an available CUDA device while the allocator or NVML is
    broken (for example a stale driver under MIG). Probing here lets every stage
    fall back to CPU instead of failing the job.
    """
    global _CUDA_OK
    if _CUDA_OK is not None:
        return _CUDA_OK
    try:
        import torch

        if not torch.cuda.is_available():
            _CUDA_OK = False
            return False
        torch.zeros(1, device="cuda")
        torch.cuda.synchronize()
        _CUDA_OK = True
    except Exception as exc:  # noqa: BLE001 - any CUDA init failure means CPU
        logger.warning("cuda probe failed, falling back to cpu: %s", exc)
        _CUDA_OK = False
    return _CUDA_OK


def _release_cuda_cache() -> None:
    if _CUDA_OK is not True:
        return
    try:
        import torch

        torch.cuda.empty_cache()
    except Exception:
        return


def _redact_url(url: str) -> str:
    return url.split("?", 1)[0]


@dataclass
class SpeakerTurn:
    speaker: str
    start: float
    end: float


@dataclass
class LanguageSegment:
    language: str
    start: float
    end: float
    text: str
    confidence: float
    words: list[tuple[float, float, str]]


DEFAULT_GPU_STAGES = "noise_reduction,enhance,separate_music"
DF_CHUNK_SECONDS = 120
DF_OVERLAP_SECONDS = 2
FFMPEG_TIMEOUT_SECONDS = 600
TRANSCRIBE_DYNAUDNORM_FILTER = "dynaudnorm=f=150:g=5:p=0.9:m=15"
RAW_VAD_PARAMETERS = {
    "onset": 0.35,
    "offset": 0.20,
    "min_silence_duration_ms": 500,
}
RAW_HALLUCINATION_SILENCE_THRESHOLD = 1.5
RAW_COMPRESSION_RATIO_THRESHOLD = 2.2
WAVEFORM_FRAME_MS = 10
WAVEFORM_MIN_SPEECH_DB = -48.0
WAVEFORM_PRE_PAD_SECONDS = 0.05
WAVEFORM_POST_PAD_SECONDS = 0.08
WAVEFORM_EDGE_SEARCH_SECONDS = 0.40
WAVEFORM_WORD_VALLEY_SECONDS = 0.08
WAVEFORM_QA_EXPAND_SECONDS = 0.25


def _raw_vad_parameters() -> dict[str, Any]:
    params = dict(RAW_VAD_PARAMETERS)
    try:
        from faster_whisper.vad import VadOptions

        fields = getattr(VadOptions, "__dataclass_fields__", None)
        if fields and "onset" not in fields and "threshold" in fields:
            return {
                "threshold": params["onset"],
                "min_silence_duration_ms": params["min_silence_duration_ms"],
            }
    except Exception:
        pass
    return params

ARABIC_DIALECT_PROMPTS = {
    "auto": (
        "محادثة بالعربية. اكتب الكلام كما يُنطق بالعامية دون تحويله إلى الفصحى."
    ),
    "msa": "محادثة بالعربية الفصحى. اكتب الكلام بالعربية دون تشكيل.",
    "egyptian": (
        "محادثة بالعامية المصرية. كلمات شائعة: إيه، عايز، مش، خالص، يعني، "
        "كده، دلوقتي، حاجة، أوي، برضو، لسه، خلاص، تمام، بص، خلينا، عشان."
    ),
    "gulf": (
        "محادثة باللهجة الخليجية. كلمات شائعة: شنو، وايد، الحين، أبي، تكفى، "
        "عشان، يعني، شلون، چذي، مو."
    ),
    "levantine": (
        "محادثة باللهجة الشامية. كلمات شائعة: شو، هلق، كتير، منيح، بدي، "
        "عنجد، هيك، ليش، كيف، هلأ."
    ),
    "maghrebi": (
        "محادثة بالدارجة المغاربية. كلمات شائعة: واش، بزاف، دابا، كيفاش، "
        "مزيان، شنو، غادي، خلاص، بصح، برك."
    ),
    "iraqi": (
        "محادثة باللهجة العراقية. كلمات شائعة: شنو، هواية، هسه، شلون، خوش، "
        "عود، ماكو، أكو، چان، گاعد."
    ),
}


def _dialect_prompt(dialect: str | None) -> str:
    return ARABIC_DIALECT_PROMPTS.get(dialect or "auto", ARABIC_DIALECT_PROMPTS["auto"])


def _gpu_stages() -> set[str] | None:
    raw = os.getenv("PARECUT_GPU_STAGES", DEFAULT_GPU_STAGES).strip().lower()
    if raw in {"", "all", "*"}:
        return None
    if raw in {"none", "cpu", "off"}:
        return set()
    return {part.strip() for part in raw.split(",") if part.strip()}


def _stage_allows_gpu(stage: str) -> bool:
    stages = _gpu_stages()
    if stages is None:
        return True
    if stage in stages:
        return True
    if stage in {"diarize", "diarization"}:
        return bool(stages & {"transcribe", "separate_speakers"})
    return False


def _device_for(stage: str) -> str:
    if not _stage_allows_gpu(stage):
        device = "cpu"
    else:
        try:
            import torch

            device = "cuda" if _cuda_usable() else "cpu"
            if device == "cuda" and "cuda_arch" not in _DEVICE_LOG:
                _DEVICE_LOG.add("cuda_arch")
                logger.info("cuda arch=%s", torch.cuda.get_arch_list())
        except Exception:
            device = "cpu"
    if stage not in _DEVICE_LOG:
        _DEVICE_LOG.add(stage)
        logger.info("%s device=%s", stage, device)
    return device


def _compute_type_for(stage: str) -> str:
    return "float16" if _device_for(stage) == "cuda" else "int8"


def _progress(job: dict, stage: str, percent: int) -> None:
    if os.getenv("PARECUT_WORKER_PROGRESS", "0") != "1":
        return
    try:
        import runpod

        runpod.serverless.progress_update(
            job, json.dumps({"stage": stage, "percent": percent})
        )
    except Exception:
        return


def _download(client: httpx.Client, url: str) -> bytes:
    response = client.get(url, follow_redirects=True)
    response.raise_for_status()
    return response.content


def _upload(client: httpx.Client, url: str, content: bytes, mime: str) -> None:
    response = client.put(url, content=content, headers={"content-type": mime})
    response.raise_for_status()


def _convert_to_wav(
    input_path: Path, output_path: Path, sample_rate: int = 48000
) -> None:
    try:
        subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(input_path),
                "-vn",
                "-ac",
                "1",
                "-ar",
                str(sample_rate),
                "-c:a",
                "pcm_s16le",
                str(output_path),
            ],
            check=True,
            capture_output=True,
            timeout=FFMPEG_TIMEOUT_SECONDS,
        )
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as exc:
        stderr = getattr(exc, "stderr", None)
        detail = (
            (stderr or b"").decode("utf-8", "replace")
            if isinstance(stderr, bytes)
            else str(stderr or exc)
        )
        raise RuntimeError(f"ffmpeg conversion failed: {detail[-1000:]}") from exc


def _normalize_for_transcription(input_path: Path, output_path: Path) -> Path:
    """Apply dynamic audio normalization to a temporary copy for ASR only.

    Lifts quiet or off-camera speakers so Whisper and Silero VAD do not drop
    them, without modifying the working WAV or any output audio artifacts.
    Falls back to ``input_path`` if normalization fails.
    """
    try:
        subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(input_path),
                "-af",
                TRANSCRIBE_DYNAUDNORM_FILTER,
                "-ar",
                "16000",
                "-ac",
                "1",
                "-c:a",
                "pcm_s16le",
                str(output_path),
            ],
            check=True,
            capture_output=True,
            timeout=FFMPEG_TIMEOUT_SECONDS,
        )
        return output_path
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as exc:
        stderr = getattr(exc, "stderr", None)
        detail = (
            (stderr or b"").decode("utf-8", "replace")
            if isinstance(stderr, bytes)
            else str(stderr or exc)
        )
        logger.warning(
            "transcription dynaudnorm failed; using unnormalized audio: %s",
            detail[-500:],
        )
        return input_path


def _wav_duration(path: Path) -> float:
    with wave.open(str(path), "rb") as reader:
        rate = reader.getframerate()
        return reader.getnframes() / rate if rate else 0.0


def _encode_audio(content: bytes, workdir: Path, fmt: str, name: str) -> bytes:
    if fmt == "wav":
        return content
    if fmt != "mp3":
        raise RuntimeError(f"unsupported audio format: {fmt}")

    source = workdir / f"{name}.src"
    target = workdir / f"{name}.mp3"
    source.write_bytes(content)
    try:
        subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(source),
                "-vn",
                "-c:a",
                "libmp3lame",
                "-b:a",
                "192k",
                str(target),
            ],
            check=True,
            capture_output=True,
            timeout=FFMPEG_TIMEOUT_SECONDS,
        )
        return target.read_bytes()
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as exc:
        stderr = getattr(exc, "stderr", None)
        detail = (
            (stderr or b"").decode("utf-8", "replace")
            if isinstance(stderr, bytes)
            else str(stderr or exc)
        )
        raise RuntimeError(f"mp3 encoding failed: {detail[-1000:]}") from exc
    finally:
        source.unlink(missing_ok=True)
        target.unlink(missing_ok=True)


def _get_model():
    global _MODEL, _STATE
    if _MODEL is None or _STATE is None:
        if _device_for("noise_reduction") != "cuda":
            # DeepFilterNet picks its own device; pin it before the model loads.
            import df.enhance as df_enhance
            import df.modules as df_modules

            df_enhance.get_device = lambda: "cpu"
            df_modules.get_device = lambda: "cpu"

        from df.enhance import init_df

        logger.info("loading DeepFilterNet3")
        _MODEL, _STATE, _ = init_df(log_file=None)
        logger.info("DeepFilterNet3 ready")
    return _MODEL, _STATE


def _deepfilternet(input_path: Path, output_path: Path) -> None:
    import torch
    from df.enhance import enhance, load_audio, save_audio

    model, state = _get_model()
    sr = state.sr()
    audio, _ = load_audio(str(input_path), sr=sr)

    # DeepFilterNet runs one forward pass over the whole signal, so a long
    # recording exhausts GPU memory. Process it in overlapping chunks and
    # cross-fade the joins; the result is the same length as the input.
    chunk = int(sr * DF_CHUNK_SECONDS)
    overlap = int(sr * DF_OVERLAP_SECONDS)
    total = audio.shape[-1]

    if total <= chunk:
        enhanced = enhance(model, state, audio)
    else:
        pieces: list[torch.Tensor] = []
        position = 0
        while position < total:
            end = min(position + chunk, total)
            segment = enhance(model, state, audio[..., position:end])
            if pieces:
                blend = min(overlap, pieces[-1].shape[-1], segment.shape[-1])
                if blend > 0:
                    fade = torch.linspace(
                        0.0,
                        1.0,
                        blend,
                        device=segment.device,
                        dtype=segment.dtype,
                    )
                    tail = (
                        pieces[-1][..., -blend:] * (1.0 - fade)
                        + segment[..., :blend] * fade
                    )
                    pieces[-1] = torch.cat(
                        [pieces[-1][..., :-blend], tail], dim=-1
                    )
                    segment = segment[..., blend:]
            pieces.append(segment)
            if end >= total:
                break
            position += chunk - overlap
        logger.info("deepfilternet chunks=%d", len(pieces))
        enhanced = torch.cat(pieces, dim=-1)

    save_audio(str(output_path), enhanced, sr)
    _release_cuda_cache()


def _dereverb(input_path: Path, output_path: Path) -> None:
    """Remove room echo/reverb in an isolated venv, falling back to passthrough."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    if not (Path(DEREVERB_PYTHON).is_file() and Path(DEREVERB_SCRIPT).is_file()):
        logger.warning(
            "dereverb runtime not installed at %s; skipping dereverb",
            DEREVERB_PYTHON,
        )
        output_path.write_bytes(input_path.read_bytes())
        return

    _release_cuda_cache()
    try:
        subprocess.run(
            [
                DEREVERB_PYTHON,
                DEREVERB_SCRIPT,
                str(input_path),
                str(output_path),
            ],
            check=True,
            capture_output=True,
            text=True,
            timeout=DEREVERB_TIMEOUT_SECONDS,
            env={
                **os.environ,
                "PARECUT_DEREVERB_DEVICE": _device_for("enhance"),
            },
        )
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as exc:
        stderr = getattr(exc, "stderr", None)
        detail = (
            (stderr or b"").decode("utf-8", "replace")
            if isinstance(stderr, bytes)
            else str(stderr or exc)
        )
        logger.warning("dereverb failed; skipping dereverb: %s", detail[-500:])
        output_path.write_bytes(input_path.read_bytes())
        return

    if not output_path.is_file() or output_path.stat().st_size == 0:
        logger.warning("dereverb produced empty output; skipping dereverb")
        output_path.write_bytes(input_path.read_bytes())


def _get_sidon_models(device: str) -> tuple[Any, Any, Any]:
    """Load and cache Sidon v0.1 TorchScript checkpoints and feature extractor."""
    cached = _SIDON_MODELS.get(device)
    if cached is not None:
        return cached

    import torch
    import transformers

    suffix = "cuda" if device == "cuda" else "cpu"
    fe_path = SIDON_MODEL_DIR / f"feature_extractor_{suffix}.pt"
    decoder_path = SIDON_MODEL_DIR / f"decoder_{suffix}.pt"
    if not fe_path.is_file() or not decoder_path.is_file():
        raise RuntimeError(
            f"Sidon v0.1 weights missing in {SIDON_MODEL_DIR} ({fe_path.name}, {decoder_path.name})"
        )

    preprocessor_dir = SIDON_MODEL_DIR / "preprocessor"
    preprocessor_source = (
        str(preprocessor_dir) if preprocessor_dir.is_dir() else "facebook/w2v-bert-2.0"
    )
    logger.info("loading Sidon v0.1 on %s from %s", device, SIDON_MODEL_DIR)
    preprocessor = transformers.SeamlessM4TFeatureExtractor.from_pretrained(
        preprocessor_source
    )
    fe = torch.jit.load(str(fe_path), map_location=device).to(device)
    decoder = torch.jit.load(str(decoder_path), map_location=device).to(device)
    fe.eval()
    decoder.eval()
    _SIDON_MODELS[device] = (fe, decoder, preprocessor)
    logger.info("Sidon v0.1 ready on %s", device)
    return fe, decoder, preprocessor


def _lag_align_torch(dry, wet, *, sample_rate: int = 48000, max_lag_ms: float = 60.0):
    """Align wet to dry via smoothed energy-envelope FFT cross-correlation.

    Neural vocoders reconstruct fresh phase, so raw waveform correlation can be
    misled by polarity flips. Correlating downsampled magnitude envelopes finds
    constant frame/decoder group delay robustly.
    """
    import torch

    length = min(dry.numel(), wet.numel())
    if length < 1024:
        return wet[:length]

    downsample = 4
    analysis_samples = min(length, sample_rate * 15)
    usable = (analysis_samples // downsample) * downsample
    if usable < 256:
        return wet[:length]

    dry_env = dry[:usable].abs().view(-1, downsample).mean(dim=-1)
    wet_env = wet[:usable].abs().view(-1, downsample).mean(dim=-1)
    dry_env = dry_env - dry_env.mean()
    wet_env = wet_env - wet_env.mean()
    if dry_env.norm() < 1e-6 or wet_env.norm() < 1e-6:
        return wet[:length]

    n_env = dry_env.numel()
    fft_size = 1 << (2 * n_env - 1).bit_length()
    corr = torch.fft.irfft(
        torch.fft.rfft(dry_env, n=fft_size)
        * torch.fft.rfft(wet_env, n=fft_size).conj(),
        n=fft_size,
    )

    max_lag_env = min(n_env - 1, int((max_lag_ms / 1000.0) * sample_rate / downsample))
    if max_lag_env <= 0:
        return wet[:length]

    pos_slice = corr[: max_lag_env + 1]
    neg_slice = corr[-max_lag_env:]
    pos_idx = int(torch.argmax(pos_slice).item())
    neg_idx = int(torch.argmax(neg_slice).item())
    if float(pos_slice[pos_idx].item()) >= float(neg_slice[neg_idx].item()):
        lag_samples = pos_idx * downsample
    else:
        lag_samples = (neg_idx - max_lag_env) * downsample

    aligned = wet[:length]
    if lag_samples > 0:
        # wet leads dry -> delay wet by lag_samples
        pad = torch.zeros(lag_samples, dtype=aligned.dtype, device=aligned.device)
        aligned = torch.cat([pad, aligned[:-lag_samples]])
    elif lag_samples < 0:
        # wet lags dry -> advance wet by -lag_samples
        shift = -lag_samples
        pad = torch.zeros(shift, dtype=aligned.dtype, device=aligned.device)
        aligned = torch.cat([aligned[shift:], pad])
    return aligned


def _phase_safe_blend_torch(dry, wet, mix: float, *, sample_rate: int = 48000):
    """Blend neural-vocoded wet audio with dry audio without comb-filtering.

    Instead of summing unaligned time-domain waveforms (which cancels out
    frequencies wherever vocoder phase differs), this aligns envelopes and
    interpolates STFT magnitudes using a single consistent phase source.
    """
    import torch

    length = min(dry.numel(), wet.numel())
    dry = dry[:length].to(torch.float32)
    wet = wet[:length].to(torch.float32)
    if length == 0:
        return dry

    amount = max(0.0, min(1.0, float(mix)))
    if amount <= 0.005:
        return dry
    if amount >= 0.995:
        return wet

    wet_aligned = _lag_align_torch(dry, wet, sample_rate=sample_rate)
    dry_rms = torch.sqrt(torch.mean(dry.square()))
    wet_rms = torch.sqrt(torch.mean(wet_aligned.square()))
    if wet_rms > 1e-6 and dry_rms > 1e-6:
        wet_aligned = wet_aligned * (dry_rms / wet_rms)

    n_fft = 2048
    hop = 512
    if length < n_fft:
        return wet_aligned if amount >= 0.5 else dry

    window = torch.hann_window(n_fft, dtype=dry.dtype, device=dry.device)
    dry_stft = torch.stft(
        dry, n_fft=n_fft, hop_length=hop, window=window, return_complex=True
    )
    wet_stft = torch.stft(
        wet_aligned, n_fft=n_fft, hop_length=hop, window=window, return_complex=True
    )

    mag = amount * wet_stft.abs() + (1.0 - amount) * dry_stft.abs()
    phase_source = wet_stft if amount >= 0.5 else dry_stft
    blended_stft = torch.polar(mag, torch.angle(phase_source))
    blended = torch.istft(
        blended_stft,
        n_fft=n_fft,
        hop_length=hop,
        window=window,
        length=length,
    )

    blended_rms = torch.sqrt(torch.mean(blended.square()))
    if blended_rms > 1e-6 and dry_rms > 1e-6:
        blended = blended * (dry_rms / blended_rms)
    peak = blended.abs().max()
    if peak > 0.98:
        blended = blended / peak * 0.98
    return blended


def _sidon_restore_waveform(
    dry_48k,
    *,
    device: str,
    fe: Any,
    decoder: Any,
    preprocessor: Any,
):
    """Run chunked Sidon v0.1 restoration on a 1D 48 kHz float32 waveform."""
    import torch
    import torchaudio

    target_n_samples = int(dry_48k.numel())
    if target_n_samples == 0:
        return dry_48k.clone()

    peak = float(dry_48k.abs().max().item())
    if peak < 1e-6:
        return dry_48k.clone()

    wav = (0.9 * (dry_48k / peak)).view(1, -1)
    wav = torchaudio.functional.highpass_biquad(wav, SIDON_SAMPLE_RATE_OUT, 50.0)
    wav_16k = torchaudio.functional.resample(
        wav, SIDON_SAMPLE_RATE_OUT, SIDON_SAMPLE_RATE_IN
    )
    wav_16k = torch.nn.functional.pad(wav_16k, (0, SIDON_TAIL_PAD_SAMPLES)).view(-1)

    chunk_size = SIDON_SAMPLE_RATE_IN * SIDON_CHUNK_SECONDS
    chunks = list(wav_16k.split(chunk_size))
    if len(chunks) > 1 and chunks[-1].numel() < 1600:
        chunks[-2] = torch.cat([chunks[-2], chunks[-1]], dim=0)
        chunks.pop()

    restoreds: list[Any] = []
    feature_cache = None
    with torch.inference_mode():
        for chunk in chunks:
            padded = torch.nn.functional.pad(chunk, (160, 160))
            inputs = preprocessor(
                padded.cpu().numpy(),
                sampling_rate=SIDON_SAMPLE_RATE_IN,
                return_tensors="pt",
            )
            features = fe(inputs["input_features"].to(device))["last_hidden_state"]
            if feature_cache is not None:
                features = torch.cat([feature_cache, features], dim=1)
            decoded = decoder(features.transpose(1, 2)).view(-1).cpu().to(torch.float32)
            if decoded.numel() > SIDON_FRAME_SAMPLES_OUT:
                restoreds.append(decoded[:-SIDON_FRAME_SAMPLES_OUT])
            else:
                restoreds.append(decoded)
            feature_cache = features[:, -1:]

    if not restoreds:
        return dry_48k.clone()

    restored = torch.cat(restoreds, dim=0)
    if restored.numel() >= target_n_samples:
        return restored[:target_n_samples]
    pad = torch.zeros(
        target_n_samples - restored.numel(), dtype=restored.dtype
    )
    return torch.cat([restored, pad], dim=0)


def _condenser_eq_and_dynamics_chain(strength: float) -> str:
    """Large-diaphragm condenser mic voicing (warm bass, clean mids, studio air)."""
    s = max(0.0, min(1.0, float(strength)))
    body_db = 3.5 * s
    mud_db = -2.2 * s
    presence_db = 1.8 * s
    air_db = 2.0 * s
    deess = 0.28 * s
    comp_ratio = 1.0 + 1.8 * s
    filters = [
        "highpass=f=65:poles=2",
        f"equalizer=f=110:t=q:w=0.85:g={body_db:.2f}",
        f"equalizer=f=300:t=q:w=1.2:g={mud_db:.2f}",
        f"equalizer=f=3200:t=q:w=1.0:g={presence_db:.2f}",
        f"treble=g={air_db:.2f}:f=9500:t=q:w=0.7",
    ]
    if deess > 0.01:
        filters.append(f"deesser=i={deess:.3f}:m=0.5:f=0.5")
    filters.extend(
        [
            "acompressor=threshold={:.5f}:ratio={:.2f}:attack=12.00:release=140.00:makeup=1:knee=3.0:detection=rms".format(
                _db_to_linear(-19.0),
                comp_ratio,
            ),
            f"alimiter=limit={_db_to_linear(-1.0):.5f}:attack=5:release=50:level=false",
        ]
    )
    return ",".join(filters)


def _parse_loudnorm_stats(stderr: str) -> dict[str, str] | None:
    start = stderr.rfind("{")
    end = stderr.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        payload = json.loads(stderr[start : end + 1])
    except json.JSONDecodeError:
        return None
    required = (
        "input_i",
        "input_tp",
        "input_lra",
        "input_thresh",
        "target_offset",
    )
    if not all(key in payload for key in required):
        return None
    if str(payload["input_i"]).lower() in {"-inf", "inf", "nan"}:
        return None
    return {key: str(payload[key]) for key in required}


def _condenser_voice(
    input_path: Path,
    output_path: Path,
    strength: float,
) -> None:
    """Apply condenser-mic acoustic sculpting + two-pass linear EBU R128 loudness."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    base_chain = _condenser_eq_and_dynamics_chain(strength)
    loudnorm_target = (
        f"loudnorm=I={CONDENSER_LOUDNESS_LUFS:.1f}"
        f":TP={CONDENSER_TRUE_PEAK_DB:.1f}"
        f":LRA={CONDENSER_LRA:.1f}"
    )

    stats: dict[str, str] | None = None
    try:
        measure = subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-loglevel",
                "info",
                "-i",
                str(input_path),
                "-af",
                f"{base_chain},{loudnorm_target}:print_format=json",
                "-f",
                "null",
                "-",
            ],
            check=True,
            capture_output=True,
            text=True,
            timeout=FFMPEG_TIMEOUT_SECONDS,
        )
        stats = _parse_loudnorm_stats(measure.stderr or "")
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as exc:
        logger.warning("condenser loudnorm measure pass failed; using single-pass: %s", exc)

    if stats is not None:
        loudnorm_pass2 = (
            f"{loudnorm_target}"
            f":measured_I={stats['input_i']}"
            f":measured_TP={stats['input_tp']}"
            f":measured_LRA={stats['input_lra']}"
            f":measured_thresh={stats['input_thresh']}"
            f":offset={stats['target_offset']}"
            ":linear=true"
        )
    else:
        loudnorm_pass2 = loudnorm_target

    try:
        subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(input_path),
                "-af",
                f"{base_chain},{loudnorm_pass2}",
                "-ar",
                "48000",
                "-ac",
                "1",
                "-c:a",
                "pcm_s16le",
                str(output_path),
            ],
            check=True,
            capture_output=True,
            timeout=FFMPEG_TIMEOUT_SECONDS,
        )
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as exc:
        stderr = getattr(exc, "stderr", None)
        detail = (
            (stderr or b"").decode("utf-8", "replace")
            if isinstance(stderr, bytes)
            else str(stderr or exc)
        )
        raise RuntimeError(f"condenser voicing failed: {detail[-1000:]}") from exc


def _sidon_enhance(
    input_path: Path,
    output_path: Path,
    mix: float,
    *,
    apply_condenser: bool = True,
) -> None:
    """Restore speech to 48 kHz with Sidon v0.1 + phase-safe blend + condenser voicing."""
    import torch
    import torchaudio

    device = _device_for("enhance")
    dry, dry_rate = torchaudio.load(str(input_path))
    dry = dry.mean(dim=0).to(torch.float32)
    if dry_rate != SIDON_SAMPLE_RATE_OUT:
        dry = torchaudio.functional.resample(dry, dry_rate, SIDON_SAMPLE_RATE_OUT)

    amount = max(0.0, min(1.0, float(mix)))
    if amount <= 0.005:
        blended = dry
    else:
        fe, decoder, preprocessor = _get_sidon_models(device)
        wet = _sidon_restore_waveform(
            dry,
            device=device,
            fe=fe,
            decoder=decoder,
            preprocessor=preprocessor,
        )
        blended = _phase_safe_blend_torch(
            dry, wet, amount, sample_rate=SIDON_SAMPLE_RATE_OUT
        )

    if blended.numel() > 0:
        peak = blended.abs().max()
        if peak > 0.98:
            blended = blended / peak * 0.98

    output_path.parent.mkdir(parents=True, exist_ok=True)
    if apply_condenser and amount > 0.05:
        raw_out = output_path.with_name(f"{output_path.stem}_sidon_raw.wav")
        try:
            torchaudio.save(
                str(raw_out),
                blended.unsqueeze(0),
                SIDON_SAMPLE_RATE_OUT,
                bits_per_sample=16,
            )
            _condenser_voice(raw_out, output_path, amount)
        finally:
            raw_out.unlink(missing_ok=True)
    else:
        torchaudio.save(
            str(output_path),
            blended.unsqueeze(0),
            SIDON_SAMPLE_RATE_OUT,
            bits_per_sample=16,
        )
    _release_cuda_cache()


def _db_to_linear(db: float) -> float:
    return 10 ** (db / 20)


def _studio_filter_chain(chain: StudioChain) -> str:
    filters: list[str] = []
    if chain.gain_db != 0:
        filters.append(f"volume={chain.gain_db:.2f}dB")
    filters.append(f"highpass=f={chain.highpass_hz:.0f}:poles=2")
    if chain.gate_enabled and chain.gate_range_db < 0:
        filters.append(
            "agate=threshold={:.5f}:ratio={:.2f}:range={:.5f}:attack=10:release=180:knee=3:detection=rms".format(
                _db_to_linear(chain.gate_threshold_db),
                chain.gate_ratio,
                _db_to_linear(chain.gate_range_db),
            )
        )
    filters.extend(
        [
            f"equalizer=f=120:t=q:w=1:g={chain.body_db:.2f}",
            f"equalizer=f=320:t=q:w=1:g={chain.mud_db:.2f}",
            f"equalizer=f=3500:t=q:w=1:g={chain.presence_db:.2f}",
        ]
    )
    if chain.deesser > 0:
        filters.append(f"deesser=i={chain.deesser:.3f}:m=0.5:f=0.5")
    filters.extend(
        [
            "acompressor=threshold={:.5f}:ratio={:.2f}:attack={:.2f}:release={:.2f}:makeup=1:knee=2.5:detection=rms".format(
                _db_to_linear(chain.compressor_threshold_db),
                chain.compressor_ratio,
                chain.compressor_attack_ms,
                chain.compressor_release_ms,
            ),
            f"alimiter=limit={_db_to_linear(chain.limiter_db):.5f}:attack=5:release=50:level=false",
            f"loudnorm=I={chain.loudness_lufs:.2f}:TP=-1.5:LRA=11",
        ]
    )
    return ",".join(filters)


def _studio_polish(
    input_path: Path,
    output_path: Path,
    chain: StudioChain,
) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(input_path),
                "-af",
                _studio_filter_chain(chain),
                "-ar",
                "48000",
                "-ac",
                "1",
                "-c:a",
                "pcm_s16le",
                str(output_path),
            ],
            check=True,
            capture_output=True,
            timeout=FFMPEG_TIMEOUT_SECONDS,
        )
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as exc:
        stderr = getattr(exc, "stderr", None)
        detail = (
            (stderr or b"").decode("utf-8", "replace")
            if isinstance(stderr, bytes)
            else str(stderr or exc)
        )
        raise RuntimeError(f"studio polish failed: {detail[-1000:]}") from exc


def prepare_audio(
    source: bytes,
    source_filename: str,
    workdir: Path,
    *,
    denoiser: Denoiser | None = None,
    denoise: bool = True,
) -> tuple[bytes, Path]:
    suffix = Path(source_filename).suffix or ".bin"
    input_path = workdir / f"source{suffix}"
    wav_path = workdir / "input.wav"
    input_path.write_bytes(source)

    logger.info("converting %s to 48 kHz mono", source_filename)
    _convert_to_wav(input_path, wav_path)

    if not denoise:
        return wav_path.read_bytes(), wav_path

    output_path = workdir / "denoised.wav"
    if denoiser is None:
        _deepfilternet(wav_path, output_path)
    else:
        denoiser(wav_path, output_path)

    return output_path.read_bytes(), output_path


def denoise_source(
    source: bytes,
    source_filename: str,
    workdir: Path,
    *,
    denoiser: Denoiser | None = None,
) -> bytes:
    return prepare_audio(
        source, source_filename, workdir, denoiser=denoiser, denoise=True
    )[0]


def _get_whisper_model():
    global _WHISPER_MODEL
    if _WHISPER_MODEL is None:
        import whisperx

        logger.info("loading WhisperX large-v3-turbo")
        _WHISPER_MODEL = whisperx.load_model(
            "large-v3-turbo",
            device=_device_for("transcribe"),
            compute_type=_compute_type_for("transcribe"),
            download_root="/root/.cache/whisperx",
        )
        logger.info("WhisperX ready")
    return _WHISPER_MODEL


def _get_raw_whisper_model(language: str = "en"):
    key = "ar" if language == "ar" else "default"
    model = _RAW_WHISPER_MODELS.get(key)
    if model is None:
        from faster_whisper import WhisperModel

        model_ref = "large-v3-turbo"
        if language == "ar":
            if Path(_ARABIC_WHISPER_MODEL).is_dir():
                model_ref = _ARABIC_WHISPER_MODEL
            else:
                logger.warning(
                    "Arabic dialect model missing at %s; using %s",
                    _ARABIC_WHISPER_MODEL,
                    model_ref,
                )
        logger.info("loading faster-whisper model for %s: %s", language, model_ref)
        model = WhisperModel(
            model_ref,
            device=_device_for("transcribe"),
            compute_type=_compute_type_for("transcribe"),
            download_root="/root/.cache/whisperx",
            local_files_only=True,
        )
        _RAW_WHISPER_MODELS[key] = model
        logger.info("faster-whisper model ready for %s", language)
    return model


def _get_align_model(language: str) -> tuple[Any, Any]:
    if language not in _ALIGN_MODELS:
        import whisperx

        logger.info("loading alignment model for %s", language)
        _ALIGN_MODELS[language] = whisperx.load_align_model(
            language_code=language,
            device=_device_for("transcribe"),
        )
        logger.info("alignment model ready for %s", language)
    return _ALIGN_MODELS[language]


def _script_ratio(text: str, language: str) -> float:
    letters = [char for char in text if char.isalpha()]
    if not letters:
        return 1.0
    if language == "ar":
        matching = sum(
            1
            for char in letters
            if "\u0600" <= char <= "\u06ff"
            or "\ufb50" <= char <= "\ufdff"
            or "\ufe70" <= char <= "\ufeff"
        )
    else:
        matching = sum(1 for char in letters if char.isascii())
    return matching / len(letters)


def _confidence_from_logprob(value: float | None) -> float:
    if value is None:
        return 0.5
    return math.exp(min(0.0, max(-5.0, value)))


def _segment_words(
    segment: dict, source: dict
) -> list[tuple[float, float, str]]:
    words: list[tuple[float, float, str]] = []
    for word in segment.get("words", []):
        start = word.get("start")
        end = word.get("end")
        text = str(word.get("word", "")).strip()
        if start is None or end is None or not text:
            continue
        words.append((float(start), float(end), text))
    if words:
        return words

    text = str(source.get("text", "")).strip()
    if not text:
        return []
    try:
        start = float(segment.get("start", source.get("start")))
        end = float(segment.get("end", source.get("end")))
    except (TypeError, ValueError):
        return []
    return [(start, end, text)]


def _segment_confidence(
    segment: dict,
    source: dict,
    words: list[tuple[float, float, str]],
) -> float:
    scores = [
        float(word["score"])
        for word in segment.get("words", [])
        if isinstance(word.get("score"), (int, float))
    ]
    alignment_score = (
        max(0.0, min(1.0, sum(scores) / len(scores))) if scores else None
    )
    avg = source.get("avg_logprob", segment.get("avg_logprob"))
    if isinstance(avg, (int, float)):
        base = _confidence_from_logprob(float(avg))
        if alignment_score is None:
            return base
        return 0.6 * base + 0.4 * alignment_score
    return alignment_score if alignment_score is not None else 0.5


def _raw_segment_confidence(segment) -> float:
    base = _confidence_from_logprob(getattr(segment, "avg_logprob", None))
    probabilities = [
        float(word.probability)
        for word in (getattr(segment, "words", None) or [])
        if getattr(word, "probability", None) is not None
    ]
    if not probabilities:
        return base
    return 0.6 * base + 0.4 * max(
        0.0, min(1.0, sum(probabilities) / len(probabilities))
    )


def _transcribe_raw(
    wav_path: Path, language: str, dialect: str | None = None
) -> list[LanguageSegment]:
    import whisperx

    model = _get_raw_whisper_model(language)
    audio = whisperx.load_audio(str(wav_path))
    prompt = _dialect_prompt(dialect) if language == "ar" else None
    segments, _info = model.transcribe(
        audio,
        language=language,
        beam_size=5,
        condition_on_previous_text=False,
        word_timestamps=True,
        vad_filter=True,
        vad_parameters=_raw_vad_parameters(),
        hallucination_silence_threshold=RAW_HALLUCINATION_SILENCE_THRESHOLD,
        compression_ratio_threshold=RAW_COMPRESSION_RATIO_THRESHOLD,
        initial_prompt=prompt,
    )

    candidates: list[LanguageSegment] = []
    for segment in segments:
        text = str(segment.text).strip()
        words = [
            (
                float(word.start),
                float(word.end),
                str(word.word).strip(),
            )
            for word in (getattr(segment, "words", None) or [])
            if word.start is not None
            and word.end is not None
            and str(word.word).strip()
        ]
        if not words and text:
            words = [(float(segment.start), float(segment.end), text)]
        if not words:
            continue
        candidates.append(
            LanguageSegment(
                language=language,
                start=float(segment.start),
                end=float(segment.end),
                text=text or " ".join(word[2] for word in words),
                confidence=_raw_segment_confidence(segment),
                words=words,
            )
        )
    return candidates


def _match_source_segment(
    aligned_segment: dict, raw_segments: list[dict]
) -> dict:
    if not raw_segments:
        return aligned_segment
    try:
        a_start = float(aligned_segment.get("start", 0.0))
        a_end = float(aligned_segment.get("end", a_start))
    except (TypeError, ValueError):
        return aligned_segment

    best = aligned_segment
    best_overlap = 0.0
    for candidate in raw_segments:
        try:
            c_start = float(candidate.get("start", 0.0))
            c_end = float(candidate.get("end", c_start))
        except (TypeError, ValueError):
            continue
        overlap = max(0.0, min(a_end, c_end) - max(a_start, c_start))
        if overlap > best_overlap:
            best_overlap = overlap
            best = candidate
    return best


def _transcribe_language(
    wav_path: Path, language: str, dialect: str | None = None
) -> list[LanguageSegment]:
    if language == "ar":
        try:
            return _transcribe_raw(wav_path, language, dialect)
        except Exception:
            logger.exception(
                "raw Arabic word-timestamp transcription failed; "
                "using WhisperX segment timestamps"
            )

    import whisperx

    model = _get_whisper_model()
    audio = whisperx.load_audio(str(wav_path))
    result = model.transcribe(audio, batch_size=8, language=language)
    segments = result.get("segments", [])
    aligned_segments = segments

    if language != "ar" and segments:
        try:
            align_model, metadata = _get_align_model(language)
            aligned = whisperx.align(
                segments,
                align_model,
                metadata,
                audio,
                device=_device_for("transcribe"),
                return_char_alignments=False,
            )
            aligned_segments = aligned.get("segments", segments)
        except Exception:
            logger.exception(
                "alignment failed for %s; using segment timestamps", language
            )

    candidates: list[LanguageSegment] = []
    for segment in aligned_segments:
        source = _match_source_segment(segment, segments)
        words = _segment_words(segment, source)
        if not words:
            continue
        candidates.append(
            LanguageSegment(
                language=language,
                start=float(segment.get("start", words[0][0])),
                end=float(segment.get("end", words[-1][1])),
                text=" ".join(word[2] for word in words).strip(),
                confidence=_segment_confidence(segment, source, words),
                words=words,
            )
        )
    return candidates


def _transcriber_language_segments(
    transcript: Transcript, language: str
) -> list[LanguageSegment]:
    result: list[LanguageSegment] = []
    for segment in transcript.segments:
        text = segment.text.strip()
        if not text:
            continue
        if segment.words:
            words = [
                (float(w.start), float(w.end), w.text.strip())
                for w in segment.words
                if w.text.strip()
            ]
        else:
            words = [(segment.start, segment.end, text)]
        result.append(
            LanguageSegment(
                language=language,
                start=segment.start,
                end=segment.end,
                text=text,
                confidence=0.75,
                words=words,
            )
        )
    return result


MERGE_PAUSE_SECONDS = 0.6
_WINDOW_MAX_SECONDS = 8.0
_SENTENCE_ENDINGS = (".", "!", "?", "؟")
_SPEECH_DETECT_NOISE_DB = -35.0
_SPEECH_DETECT_MIN_SILENCE = 0.3
_GAP_RETRY_MIN_SECONDS = 1.0
_GAP_RETRY_PAD_SECONDS = 0.25
_GAP_RETRY_MAX_COUNT = 8


def _serialize_language_pass(
    segments: list[LanguageSegment],
) -> list[dict[str, object]]:
    items: list[dict[str, object]] = []
    for seg in segments:
        text = seg.text.strip()
        if not text:
            continue
        words = [
            [round(float(ws), 3), round(float(we), 3), str(wt).strip()]
            for ws, we, wt in seg.words
            if str(wt).strip()
        ]
        items.append(
            {
                "start": round(float(seg.start), 3),
                "end": round(float(seg.end), 3),
                "text": text,
                "confidence": round(float(seg.confidence), 4),
                "words": words,
            }
        )
    return items


def _covered_seconds(spans: list[tuple[float, float]]) -> float:
    if not spans:
        return 0.0
    ordered = sorted((min(s, e), max(s, e)) for s, e in spans if e > s)
    if not ordered:
        return 0.0
    merged_s, merged_e = ordered[0]
    total = 0.0
    for s, e in ordered[1:]:
        if s <= merged_e:
            merged_e = max(merged_e, e)
        else:
            total += merged_e - merged_s
            merged_s, merged_e = s, e
    total += merged_e - merged_s
    return round(total, 2)


def _split_candidate_chunks(
    candidate: LanguageSegment,
    *,
    max_duration: float = _WINDOW_MAX_SECONDS,
    pause_gap: float = MERGE_PAUSE_SECONDS,
) -> list[LanguageSegment]:
    words = [
        (float(ws), float(we), str(wt).strip())
        for ws, we, wt in candidate.words
        if str(wt).strip()
    ]
    if len(words) <= 1:
        text = candidate.text.strip()
        if not text:
            return []
        return [candidate]

    chunks: list[LanguageSegment] = []
    current: list[tuple[float, float, str]] = [words[0]]
    for word in words[1:]:
        prev = current[-1]
        pause = (word[0] - prev[1]) >= pause_gap
        sentence_end = prev[2].rstrip().endswith(_SENTENCE_ENDINGS)
        too_long = (word[1] - current[0][0]) >= max_duration
        if pause or sentence_end or too_long:
            chunks.append(
                LanguageSegment(
                    language=candidate.language,
                    start=current[0][0],
                    end=max(current[0][0], current[-1][1]),
                    text=" ".join(w[2] for w in current).strip(),
                    confidence=candidate.confidence,
                    words=current,
                )
            )
            current = [word]
        else:
            current.append(word)

    if current:
        chunks.append(
            LanguageSegment(
                language=candidate.language,
                start=current[0][0],
                end=max(current[0][0], current[-1][1]),
                text=" ".join(w[2] for w in current).strip(),
                confidence=candidate.confidence,
                words=current,
            )
        )
    return chunks


def _subtract_intervals(
    base: list[tuple[float, float]],
    subtract: list[tuple[float, float]],
) -> list[tuple[float, float]]:
    if not base or not subtract:
        return list(base)
    ordered_sub = sorted((min(s, e), max(s, e)) for s, e in subtract if e > s)
    remaining: list[tuple[float, float]] = []
    for b_start, b_end in base:
        if b_end <= b_start:
            continue
        cur_start = b_start
        for s_start, s_end in ordered_sub:
            if s_end <= cur_start:
                continue
            if s_start >= b_end:
                break
            if s_start > cur_start:
                remaining.append((cur_start, s_start))
            cur_start = max(cur_start, s_end)
            if cur_start >= b_end:
                break
        if cur_start < b_end:
            remaining.append((cur_start, b_end))
    return remaining


def _carve_uncovered_candidate(
    candidate: LanguageSegment,
    covered_spans: list[tuple[float, float]],
    *,
    pad: float = 0.05,
) -> list[LanguageSegment]:
    if not covered_spans:
        return [candidate]

    padded = [(cs - pad, ce + pad) for cs, ce in covered_spans]
    words = [
        (float(ws), float(we), str(wt).strip())
        for ws, we, wt in candidate.words
        if str(wt).strip()
    ]
    if len(words) > 1:
        kept_words: list[tuple[float, float, str]] = []
        for ws, we, wt in words:
            mid = 0.5 * (ws + we)
            if any(ps <= mid <= pe for ps, pe in padded):
                continue
            kept_words.append((ws, we, wt))
        if not kept_words:
            return []
        carved = LanguageSegment(
            language=candidate.language,
            start=kept_words[0][0],
            end=max(kept_words[0][0], kept_words[-1][1]),
            text=" ".join(w[2] for w in kept_words).strip(),
            confidence=candidate.confidence,
            words=kept_words,
        )
        return _split_candidate_chunks(carved)

    # Single-word / unsplit stub segment: keep substantial uncovered tails.
    duration = max(0.01, candidate.end - candidate.start)
    leftovers = _subtract_intervals([(candidate.start, candidate.end)], padded)
    results: list[LanguageSegment] = []
    for ls, le in leftovers:
        span = le - ls
        if span >= 0.5 and span > 0.35 * duration:
            results.append(
                LanguageSegment(
                    language=candidate.language,
                    start=ls,
                    end=le,
                    text=candidate.text.strip(),
                    confidence=candidate.confidence,
                    words=[(ls, le, candidate.text.strip())],
                )
            )
    return results


def _overlapping(a: LanguageSegment, b: LanguageSegment) -> bool:
    overlap = max(0.0, min(a.end, b.end) - max(a.start, b.start))
    shorter = min(max(0.01, a.end - a.start), max(0.01, b.end - b.start))
    return overlap > 0.35 and overlap > 0.3 * shorter


def _merge_language_segments(
    candidates: list[LanguageSegment],
) -> list[LanguageSegment]:
    scored: list[tuple[float, LanguageSegment]] = []
    for raw_candidate in candidates:
        text = raw_candidate.text.strip()
        if not text:
            continue
        ratio = _script_ratio(text, raw_candidate.language)
        if any(char.isalpha() for char in text) and ratio < 0.2:
            continue
        for chunk in _split_candidate_chunks(raw_candidate):
            chunk_text = chunk.text.strip()
            if not chunk_text:
                continue
            chunk_ratio = _script_ratio(chunk_text, chunk.language)
            if any(char.isalpha() for char in chunk_text) and chunk_ratio < 0.2:
                continue
            scored.append((chunk.confidence + 2.0 * chunk_ratio, chunk))

    scored.sort(key=lambda item: item[0], reverse=True)
    selected: list[LanguageSegment] = []
    covered_spans: list[tuple[float, float]] = []
    for _score, candidate in scored:
        if not any(_overlapping(candidate, other) for other in selected):
            selected.append(candidate)
            covered_spans.append((candidate.start, candidate.end))
            continue
        # Never discard an entire segment because part of it overlapped another:
        # carve out only the already-covered words and keep uncovered portions.
        for remainder in _carve_uncovered_candidate(candidate, covered_spans):
            if any(_overlapping(remainder, other) for other in selected):
                continue
            selected.append(remainder)
            covered_spans.append((remainder.start, remainder.end))

    selected.sort(key=lambda item: item.start)
    return selected


def _detect_speech_regions(
    wav_path: Path,
    duration: float | None = None,
    *,
    noise_db: float = _SPEECH_DETECT_NOISE_DB,
    min_silence: float = _SPEECH_DETECT_MIN_SILENCE,
) -> list[tuple[float, float]]:
    if not wav_path.is_file():
        return []
    total_duration = (
        float(duration)
        if duration is not None and duration > 0
        else _wav_duration(wav_path)
    )
    if total_duration <= 0:
        return []

    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-nostats",
        "-i",
        str(wav_path),
        "-af",
        f"silencedetect=noise={noise_db}dB:d={min_silence}",
        "-f",
        "null",
        "-",
    ]
    try:
        proc = subprocess.run(
            cmd,
            check=False,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
    except OSError:
        return []

    silences: list[tuple[float, float]] = []
    current_start: float | None = None
    for line in (proc.stderr or "").splitlines():
        if "silence_start:" in line:
            try:
                current_start = float(line.split("silence_start:", 1)[1].strip().split()[0])
            except (IndexError, ValueError):
                current_start = None
        elif "silence_end:" in line:
            try:
                end_val = float(line.split("silence_end:", 1)[1].strip().split()[0])
            except (IndexError, ValueError):
                continue
            start_val = current_start if current_start is not None else 0.0
            silences.append((max(0.0, start_val), min(total_duration, end_val)))
            current_start = None
    if current_start is not None and current_start < total_duration:
        silences.append((max(0.0, current_start), total_duration))

    speech = _subtract_intervals([(0.0, total_duration)], silences)
    return [
        (round(s, 3), round(e, 3))
        for s, e in speech
        if (e - s) >= 0.2
    ]


def _uncovered_speech_regions(
    speech_regions: list[tuple[float, float]],
    covered_spans: list[tuple[float, float]],
    *,
    min_gap_seconds: float = _GAP_RETRY_MIN_SECONDS,
    pad_seconds: float = _GAP_RETRY_PAD_SECONDS,
) -> list[tuple[float, float]]:
    if not speech_regions:
        return []
    padded = [
        (max(0.0, s - pad_seconds), e + pad_seconds)
        for s, e in covered_spans
        if e > s
    ]
    leftovers = _subtract_intervals(speech_regions, padded)
    return [
        (round(s, 3), round(e, 3))
        for s, e in leftovers
        if (e - s) >= min_gap_seconds
    ]


def _slice_wav(
    wav_path: Path, start_s: float, end_s: float, out_path: Path
) -> bool:
    try:
        with wave.open(str(wav_path), "rb") as reader:
            params = reader.getparams()
            sr = reader.getframerate()
            nframes = reader.getnframes()
            start_frame = max(0, min(nframes, int(round(start_s * sr))))
            end_frame = max(start_frame, min(nframes, int(round(end_s * sr))))
            if end_frame <= start_frame:
                return False
            reader.setpos(start_frame)
            frames = reader.readframes(end_frame - start_frame)
        with wave.open(str(out_path), "wb") as writer:
            writer.setparams(params)
            writer.writeframes(frames)
        return True
    except (OSError, wave.Error):
        return False


def _offset_language_segment(
    seg: LanguageSegment, offset_s: float
) -> LanguageSegment:
    return LanguageSegment(
        language=seg.language,
        start=round(seg.start + offset_s, 3),
        end=round(seg.end + offset_s, 3),
        text=seg.text,
        confidence=seg.confidence,
        words=[
            (round(ws + offset_s, 3), round(we + offset_s, 3), wt)
            for ws, we, wt in seg.words
        ],
    )


def transcribe_languages(
    wav_path: Path,
    languages: list[str] | None = None,
    arabic_dialect: str | None = None,
    *,
    transcriber: Transcriber | None = None,
    language_passes_out: dict[str, list[dict[str, object]]] | None = None,
    diagnostics_out: dict[str, object] | None = None,
) -> Transcript:
    selected = list(dict.fromkeys(languages or ["en"]))
    candidates: list[LanguageSegment] = []
    pass_stats: dict[str, dict[str, object]] = {}
    speech_regions: list[tuple[float, float]] = []
    retried_gaps = 0
    recovered_gap_segments = 0

    if transcriber is not None:
        for language in selected:
            lang_segments = _transcriber_language_segments(
                transcriber(wav_path, language), language
            )
            pass_stats[language] = {
                "segments": len(lang_segments),
                "covered_seconds": _covered_seconds(
                    [(seg.start, seg.end) for seg in lang_segments]
                ),
            }
            if language_passes_out is not None:
                language_passes_out[language] = _serialize_language_pass(lang_segments)
            candidates.extend(lang_segments)
    else:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            asr_wav = _normalize_for_transcription(
                wav_path, tmp_dir / "transcribe_norm.wav"
            )
            try:
                asr_duration = _wav_duration(asr_wav)
            except (OSError, wave.Error):
                asr_duration = 0.0
            speech_regions = (
                _detect_speech_regions(asr_wav, asr_duration)
                if asr_duration > 0
                else []
            )
            per_lang_segments: dict[str, list[LanguageSegment]] = {
                lang: [] for lang in selected
            }
            for language in selected:
                lang_segments = _transcribe_language(
                    asr_wav, language, arabic_dialect
                )
                per_lang_segments[language].extend(lang_segments)
                pass_stats[language] = {
                    "segments": len(lang_segments),
                    "covered_seconds": _covered_seconds(
                        [(seg.start, seg.end) for seg in lang_segments]
                    ),
                }
                candidates.extend(lang_segments)

            # Retry any uncovered speech regions (> 1s) in isolation in all selected languages.
            if speech_regions and asr_duration > 0:
                initial_kept = (
                    candidates
                    if len(selected) == 1
                    else _merge_language_segments(candidates)
                )
                uncovered = _uncovered_speech_regions(
                    speech_regions,
                    [(seg.start, seg.end) for seg in initial_kept],
                )
                for gap_idx, (gap_start, gap_end) in enumerate(
                    uncovered[:_GAP_RETRY_MAX_COUNT]
                ):
                    slice_start = max(0.0, gap_start - _GAP_RETRY_PAD_SECONDS)
                    slice_end = min(asr_duration, gap_end + _GAP_RETRY_PAD_SECONDS)
                    slice_path = tmp_dir / f"gap_{gap_idx}.wav"
                    if not _slice_wav(asr_wav, slice_start, slice_end, slice_path):
                        continue
                    retried_gaps += 1
                    for language in selected:
                        try:
                            retry_segs = _transcribe_language(
                                slice_path, language, arabic_dialect
                            )
                        except Exception:
                            logger.exception(
                                "gap retry transcription failed for %s [%.2f-%.2f]",
                                language,
                                slice_start,
                                slice_end,
                            )
                            continue
                        for rseg in retry_segs:
                            shifted = _offset_language_segment(rseg, slice_start)
                            per_lang_segments[language].append(shifted)
                            candidates.append(shifted)
                            recovered_gap_segments += 1

            if language_passes_out is not None:
                for language in selected:
                    per_lang_segments[language].sort(key=lambda s: s.start)
                    language_passes_out[language] = _serialize_language_pass(
                        per_lang_segments[language]
                    )

    if not candidates:
        if diagnostics_out is not None:
            diagnostics_out.update(
                {
                    "passes": pass_stats,
                    "merged_segments": 0,
                    "merged_covered_seconds": 0.0,
                    "speech_seconds": _covered_seconds(speech_regions),
                    "retried_gaps": retried_gaps,
                    "recovered_gap_segments": recovered_gap_segments,
                    "speech_regions": [
                        [round(s, 3), round(e, 3)] for s, e in speech_regions
                    ],
                }
            )
        logger.info(
            "transcription_worker passes=%s merged_segments=0 merged_covered_s=0.0 speech_s=%.2f retried_gaps=%d recovered=%d",
            pass_stats,
            _covered_seconds(speech_regions),
            retried_gaps,
            recovered_gap_segments,
        )
        return Transcript(speakers=[], segments=[])

    kept = (
        candidates
        if len(selected) == 1
        else _merge_language_segments(candidates)
    )
    merged_covered = _covered_seconds([(seg.start, seg.end) for seg in kept])
    if diagnostics_out is not None:
        diagnostics_out.update(
            {
                "passes": pass_stats,
                "merged_segments": len(kept),
                "merged_covered_seconds": merged_covered,
                "speech_seconds": _covered_seconds(speech_regions),
                "retried_gaps": retried_gaps,
                "recovered_gap_segments": recovered_gap_segments,
                "speech_regions": [
                    [round(s, 3), round(e, 3)] for s, e in speech_regions
                ],
            }
        )
    logger.info(
        "transcription_worker passes=%s merged_segments=%d merged_covered_s=%.2f speech_s=%.2f retried_gaps=%d recovered=%d",
        pass_stats,
        len(kept),
        merged_covered,
        _covered_seconds(speech_regions),
        retried_gaps,
        recovered_gap_segments,
    )

    words = [
        TranscriptSegment(
            speaker="SPEAKER_01",
            start=start,
            end=end,
            text=text,
            words=[TranscriptWord(start=start, end=end, text=text)],
        )
        for candidate in kept
        for start, end, text in candidate.words
        if text
    ]
    words.sort(key=lambda word: word.start)
    return Transcript(
        speakers=["SPEAKER_01"] if words else [],
        segments=words,
    )


def merge_words(transcript: Transcript) -> Transcript:
    if not transcript.segments:
        return transcript

    merged: list[TranscriptSegment] = []
    current = transcript.segments[0].model_copy(deep=True)
    for segment in transcript.segments[1:]:
        text = current.text.rstrip()
        same_speaker = segment.speaker == current.speaker
        sentence_end = text.endswith((".", "!", "?", "؟"))
        pause_gap = (segment.start - current.end) >= MERGE_PAUSE_SECONDS
        too_long = (segment.end - current.start) >= 8.0
        if same_speaker and not sentence_end and not pause_gap and not too_long:
            prev_end = current.end
            current.text = f"{text} {segment.text.lstrip()}".strip()
            current.end = max(current.end, segment.end)
            if current.words or segment.words:
                left_words = current.words or [
                    TranscriptWord(
                        start=current.start, end=prev_end, text=text
                    )
                ]
                right_words = segment.words or [
                    TranscriptWord(
                        start=segment.start,
                        end=segment.end,
                        text=segment.text.strip(),
                    )
                ]
                current.words = [*left_words, *right_words]
        else:
            merged.append(current)
            current = segment.model_copy(deep=True)
    merged.append(current)
    return Transcript(speakers=transcript.speakers, segments=merged)


def _build_loudness_map(
    wav_path: Path, frame_ms: int = WAVEFORM_FRAME_MS
) -> tuple[list[float], float]:
    with wave.open(str(wav_path), "rb") as reader:
        nchannels = reader.getnchannels()
        sampwidth = reader.getsampwidth()
        framerate = reader.getframerate()
        nframes = reader.getnframes()
        raw = reader.readframes(nframes)

    if sampwidth != 2 or nframes <= 0 or framerate <= 0:
        return [], 0.0

    duration = nframes / framerate
    samples_per_frame = max(1, int(round(framerate * frame_ms / 1000.0)))

    try:
        import numpy as np

        arr = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
        if nchannels > 1:
            arr = arr.reshape(-1, nchannels).mean(axis=1)
        pad = (-arr.size) % samples_per_frame
        if pad:
            arr = np.pad(arr, (0, pad))
        frames = arr.reshape(-1, samples_per_frame)
        rms = np.sqrt(np.mean(frames * frames, axis=1))
        db = (20.0 * np.log10(np.maximum(rms, 1e-9))).tolist()
        return db, duration
    except ImportError:
        pass

    samples = array.array("h")
    samples.frombytes(raw[: len(raw) - (len(raw) % 2)])
    if nchannels > 1:
        mono = [
            sum(samples[i : i + nchannels]) / (nchannels * 32768.0)
            for i in range(0, len(samples) - nchannels + 1, nchannels)
        ]
    else:
        mono = [value / 32768.0 for value in samples]

    db_list: list[float] = []
    for start in range(0, len(mono), samples_per_frame):
        chunk = mono[start : start + samples_per_frame]
        if not chunk:
            continue
        rms_val = math.sqrt(sum(v * v for v in chunk) / len(chunk))
        db_list.append(20.0 * math.log10(max(rms_val, 1e-9)))
    return db_list, duration


def _speech_threshold_db(loudness_db: list[float]) -> float:
    if not loudness_db:
        return WAVEFORM_MIN_SPEECH_DB
    active = sorted(value for value in loudness_db if value > -100.0)
    if not active or len(active) < 0.7 * len(loudness_db):
        return WAVEFORM_MIN_SPEECH_DB
    p15 = active[int(0.15 * (len(active) - 1))]
    return max(WAVEFORM_MIN_SPEECH_DB, min(-32.0, p15 + 10.0))


def snap_transcript_to_waveform(
    transcript: Transcript, wav_path: Path
) -> Transcript:
    if not transcript.segments:
        return transcript

    loudness_db, duration = _build_loudness_map(wav_path)
    if not loudness_db or max(loudness_db) < WAVEFORM_MIN_SPEECH_DB:
        return transcript

    frame_s = WAVEFORM_FRAME_MS / 1000.0
    n_frames = len(loudness_db)
    threshold_db = _speech_threshold_db(loudness_db)

    def to_idx(t: float) -> int:
        return max(0, min(n_frames - 1, int(round(t / frame_s))))

    def find_speech_onset(t: float, lo_t: float, hi_t: float) -> float:
        idx = to_idx(t)
        lo = to_idx(lo_t)
        hi = to_idx(hi_t)
        if loudness_db[idx] < threshold_db:
            for i in range(idx, hi + 1):
                if loudness_db[i] >= threshold_db:
                    return i * frame_s
            return t
        i = idx
        while i > lo and loudness_db[i - 1] >= threshold_db:
            i -= 1
        return i * frame_s

    def find_speech_offset(t: float, lo_t: float, hi_t: float) -> float:
        idx = to_idx(t)
        lo = to_idx(lo_t)
        hi = to_idx(hi_t)
        if loudness_db[idx] < threshold_db:
            for i in range(idx, lo - 1, -1):
                if loudness_db[i] >= threshold_db:
                    return min(duration, (i + 1) * frame_s)
            return t
        i = idx
        while i < hi and loudness_db[i] >= threshold_db:
            i += 1
        return min(duration, i * frame_s)

    def qa_edge(t: float, direction: int, limit_t: float) -> float:
        idx = to_idx(t)
        if loudness_db[idx] < threshold_db:
            return t
        limit_idx = to_idx(limit_t)
        best_idx = idx
        best_db = loudness_db[idx]
        step = -1 if direction < 0 else 1
        i = idx + step
        while (i >= limit_idx) if step < 0 else (i <= limit_idx):
            val = loudness_db[i]
            if val < threshold_db:
                return min(duration, max(0.0, i * frame_s))
            if val < best_db:
                best_db = val
                best_idx = i
            i += step
        return min(duration, max(0.0, best_idx * frame_s))

    ordered = sorted(
        (seg.model_copy(deep=True) for seg in transcript.segments),
        key=lambda seg: (seg.start, seg.end),
    )
    speech_bounds: list[tuple[float, float]] = []

    for idx_seg, seg in enumerate(ordered):
        prev_bound = ordered[idx_seg - 1].end if idx_seg > 0 else 0.0
        next_bound = (
            ordered[idx_seg + 1].start if idx_seg + 1 < len(ordered) else duration
        )

        speech_start = find_speech_onset(
            seg.start,
            max(prev_bound, seg.start - WAVEFORM_EDGE_SEARCH_SECONDS),
            min(seg.end, seg.start + WAVEFORM_EDGE_SEARCH_SECONDS),
        )
        speech_end = find_speech_offset(
            seg.end,
            max(speech_start, seg.end - WAVEFORM_EDGE_SEARCH_SECONDS),
            min(next_bound, seg.end + WAVEFORM_EDGE_SEARCH_SECONDS),
        )
        if speech_end <= speech_start:
            speech_start, speech_end = seg.start, max(seg.end, seg.start + frame_s)
        speech_bounds.append((speech_start, speech_end))

        if seg.words:
            words = seg.words
            if abs(words[0].start - speech_start) <= WAVEFORM_EDGE_SEARCH_SECONDS:
                words[0].start = speech_start
            if abs(words[-1].end - speech_end) <= WAVEFORM_EDGE_SEARCH_SECONDS:
                words[-1].end = max(speech_end, words[-1].start + frame_s)

            for k in range(len(words) - 1):
                left = words[k]
                right = words[k + 1]
                if abs(right.start - left.end) <= 0.12:
                    mid = 0.5 * (left.end + right.start)
                    lo_w = max(left.start + frame_s, mid - WAVEFORM_WORD_VALLEY_SECONDS)
                    hi_w = min(right.end - frame_s, mid + WAVEFORM_WORD_VALLEY_SECONDS)
                    if hi_w > lo_w:
                        lo_i, hi_i = to_idx(lo_w), to_idx(hi_w)
                        valley_i = min(
                            range(lo_i, hi_i + 1), key=lambda f: loudness_db[f]
                        )
                        snapped = valley_i * frame_s
                        left.end = snapped
                        right.start = snapped

            for k, word in enumerate(words):
                if k > 0 and word.start < words[k - 1].end:
                    word.start = words[k - 1].end
                if word.end <= word.start:
                    word.end = min(duration, word.start + frame_s)

        padded_start = max(0.0, speech_start - WAVEFORM_PRE_PAD_SECONDS)
        padded_end = min(duration, speech_end + WAVEFORM_POST_PAD_SECONDS)

        seg.start = qa_edge(
            padded_start, -1, max(0.0, padded_start - WAVEFORM_QA_EXPAND_SECONDS)
        )
        seg.end = qa_edge(
            padded_end, 1, min(duration, padded_end + WAVEFORM_QA_EXPAND_SECONDS)
        )
        if seg.end <= seg.start:
            seg.end = min(duration, seg.start + frame_s)

    for idx_seg in range(len(ordered) - 1):
        left_seg = ordered[idx_seg]
        right_seg = ordered[idx_seg + 1]
        if left_seg.end > right_seg.start:
            gap_lo = speech_bounds[idx_seg][1]
            gap_hi = speech_bounds[idx_seg + 1][0]
            if gap_hi > gap_lo:
                lo_i, hi_i = to_idx(gap_lo), to_idx(gap_hi)
                split = min(range(lo_i, hi_i + 1), key=lambda f: loudness_db[f]) * frame_s
            else:
                split = 0.5 * (left_seg.end + right_seg.start)
            left_seg.end = max(left_seg.start + frame_s, split)
            right_seg.start = min(right_seg.end - frame_s, left_seg.end)

    return Transcript(speakers=transcript.speakers, segments=ordered)


def diarize_audio(
    wav_path: Path, *, diarizer: Diarizer | None = None
) -> list[SpeakerTurn]:
    if diarizer is not None:
        return diarizer(wav_path)

    _release_cuda_cache()
    with tempfile.TemporaryDirectory() as tmp:
        diar_wav = Path(tmp) / "diarize.wav"
        turns_path = Path(tmp) / "turns.json"
        logger.info("running Nemotron diarization")
        _convert_to_wav(wav_path, diar_wav, sample_rate=16000)

        try:
            subprocess.run(
                [
                    NEMOTRON_PYTHON,
                    NEMOTRON_SCRIPT,
                    str(diar_wav),
                    str(turns_path),
                ],
                check=True,
                capture_output=True,
                text=True,
                timeout=900,
                env={
                    **os.environ,
                    "PARECUT_NEMOTRON_DEVICE": _device_for("diarize"),
                },
            )
        except subprocess.CalledProcessError as exc:
            stderr = (exc.stderr or "")[-1000:]
            raise RuntimeError(f"Nemotron diarization failed: {stderr}") from exc
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("Nemotron diarization timed out") from exc
        except OSError as exc:
            raise RuntimeError(f"Nemotron diarization failed: {exc}") from exc

        payload = json.loads(turns_path.read_text(encoding="utf-8"))

    return [
        SpeakerTurn(
            speaker=str(item["speaker"]),
            start=float(item["start"]),
            end=float(item["end"]),
        )
        for item in payload
    ]


def _overlap(segment: TranscriptSegment, turn: SpeakerTurn) -> float:
    return max(0.0, min(segment.end, turn.end) - max(segment.start, turn.start))


def _turn_distance(segment: TranscriptSegment, turn: SpeakerTurn) -> float:
    mid = (segment.start + segment.end) / 2.0
    if turn.start <= mid <= turn.end:
        return 0.0
    return min(abs(mid - turn.start), abs(mid - turn.end))


def assign_speakers(
    transcript: Transcript, turns: list[SpeakerTurn]
) -> Transcript:
    if not turns:
        return transcript

    speakers = sorted({turn.speaker for turn in turns})
    segments = []
    for segment in transcript.segments:
        best = max(turns, key=lambda turn: _overlap(segment, turn))
        if _overlap(segment, best) > 0:
            speaker = best.speaker
        else:
            nearest = min(turns, key=lambda turn: _turn_distance(segment, turn))
            speaker = nearest.speaker
        segments.append(segment.model_copy(update={"speaker": speaker}))

    return Transcript(speakers=speakers, segments=segments)


def _get_demucs_model():
    global _DEMUCS_MODEL
    if _DEMUCS_MODEL is None:
        from demucs.pretrained import get_model

        logger.info("loading Demucs htdemucs_ft")
        _DEMUCS_MODEL = get_model("htdemucs_ft")
        logger.info("Demucs ready")
    return _DEMUCS_MODEL


def separate_music(
    wav_path: Path,
    workdir: Path,
    *,
    separator: Separator | None = None,
) -> tuple[bytes, bytes]:
    if separator is not None:
        return separator(wav_path, workdir)

    import torchaudio
    from demucs.apply import apply_model
    from demucs.audio import AudioFile

    model = _get_demucs_model()
    wav = AudioFile(str(wav_path)).read(
        streams=0, samplerate=model.samplerate, channels=model.audio_channels
    )
    ref = wav.mean(0)
    wav = (wav - ref.mean()) / (ref.std() + 1e-8)
    sources = apply_model(
        model,
        wav[None],
        device=_device_for("separate_music"),
        progress=False,
    )[0]
    sources = sources * ref.std() + ref.mean()

    music = sources[0] + sources[1] + sources[2]
    dialogue = sources[3]

    music_path = workdir / "music.wav"
    dialogue_path = workdir / "dialogue.wav"
    torchaudio.save(str(music_path), music.cpu(), model.samplerate)
    torchaudio.save(str(dialogue_path), dialogue.cpu(), model.samplerate)
    _release_cuda_cache()
    return music_path.read_bytes(), dialogue_path.read_bytes()


def gated_speaker_tracks(
    wav_path: Path, turns: list[SpeakerTurn]
) -> dict[str, bytes]:
    with wave.open(str(wav_path), "rb") as reader:
        params = reader.getparams()
        frames = reader.readframes(reader.getnframes())

    width = params.sampwidth * params.nchannels
    total = len(frames) // width if width else 0
    tracks: dict[str, bytes] = {}

    for speaker in sorted({turn.speaker for turn in turns}):
        out = bytearray(len(frames))
        for turn in turns:
            if turn.speaker != speaker:
                continue
            start = max(0, int(turn.start * params.framerate))
            end = min(total, int(turn.end * params.framerate))
            if end <= start:
                continue
            out[start * width : end * width] = frames[start * width : end * width]

        buf = io.BytesIO()
        with wave.open(buf, "wb") as writer:
            writer.setparams(params)
            writer.writeframes(bytes(out))
        tracks[speaker] = buf.getvalue()

    return tracks


def _artifact_content(
    artifact: dict[str, str],
    source: bytes,
    denoised: bytes | None,
    enhanced: bytes | None,
    transcript: Transcript,
    plan,
    roles: dict[str, SpeakerRole],
    meta: RoughCutMeta,
    music: bytes | None,
    dialogue: bytes | None,
    speaker_outputs: dict[str, bytes],
) -> bytes | None:
    kind = artifact["kind"]
    fmt = artifact["format"]

    if kind == "cleaned_audio":
        return denoised or source
    if kind == "enhanced_audio":
        if enhanced is None:
            raise RuntimeError(
                "Enhancement is enabled but the enhancer produced no audio"
            )
        return enhanced
    if kind == "stem_music":
        return music
    if kind == "stem_dialogue":
        return dialogue
    if kind == "stem_speaker":
        return speaker_outputs.get(artifact["key"])
    if kind == "rough_cut_md":
        return render_rough_cut_md(meta, transcript).encode()
    if kind == "transcript_before":
        return render_transcript(
            transcript, [], {}, meta.fps, variant="before", fmt=fmt
        ).encode()
    if kind == "transcript_after":
        return render_transcript(
            transcript, plan, roles, meta.fps, variant="after", fmt=fmt
        ).encode()
    return source


def _artifact_label(
    artifact: dict[str, str],
    *,
    studio: bool = False,
    speaker: str | None = None,
) -> str:
    kind = artifact["kind"]
    if kind == "cleaned_audio":
        return "Denoised Audio (DeepFilterNet3)"
    if kind == "enhanced_audio":
        if studio:
            return "AI Enhanced Audio + Studio (Sidon 48 kHz)"
        return "AI Enhanced Audio (Sidon 48 kHz)"
    if kind == "stem_music":
        return "Music Stem (Demucs)"
    if kind == "stem_dialogue":
        return "Dialogue Stem (Demucs)"
    if kind == "stem_speaker":
        if speaker:
            return f"{speaker.replace('SPEAKER_', 'Speaker ')} (gated)"
        suffix = Path(artifact["key"]).stem.rsplit("_", 1)[-1]
        return f"Speaker {suffix} (gated)"
    if kind == "transcript_before":
        return "Transcript (Before Cut)"
    if kind == "transcript_after":
        return "Transcript (After Cut)"
    if kind == "rough_cut_md":
        return "ROUGH-CUT.md"
    return artifact["label"]


def handler(
    job: dict,
    client: httpx.Client | None = None,
    *,
    denoiser: Denoiser | None = None,
    dereverber: Dereverber | None = None,
    enhancer: Enhancer | None = None,
    polisher: StudioPolisher | None = None,
    transcriber: Transcriber | None = None,
    diarizer: Diarizer | None = None,
    separator: Separator | None = None,
) -> dict[str, Any]:
    data = job["input"]
    config = PipelineConfig.model_validate(data["pipeline"])
    owns_client = client is None
    client = client or httpx.Client(timeout=600)
    source_filename = data.get("source_filename", "source")

    try:
        return _run_handler(
            job,
            data,
            config,
            client,
            source_filename,
            denoiser=denoiser,
            dereverber=dereverber,
            enhancer=enhancer,
            polisher=polisher,
            transcriber=transcriber,
            diarizer=diarizer,
            separator=separator,
        )
    finally:
        if owns_client:
            client.close()


def _run_handler(
    job: dict,
    data: dict,
    config: PipelineConfig,
    client: httpx.Client,
    source_filename: str,
    *,
    denoiser: Denoiser | None = None,
    dereverber: Dereverber | None = None,
    enhancer: Enhancer | None = None,
    polisher: StudioPolisher | None = None,
    transcriber: Transcriber | None = None,
    diarizer: Diarizer | None = None,
    separator: Separator | None = None,
) -> dict[str, Any]:
    logger.info("downloading source %s", _redact_url(data["source_url"]))
    source = _download(client, data["source_url"])
    logger.info("downloaded %d bytes", len(source))

    with tempfile.TemporaryDirectory() as tmp:
        workdir = Path(tmp)
        denoise = config.noise_reduction or config.enhance
        if config.noise_reduction:
            _progress(job, "noise_reduction", 10)
        denoised, working_wav = prepare_audio(
            source,
            source_filename,
            workdir,
            denoiser=denoiser,
            denoise=denoise,
        )
        if config.noise_reduction:
            _progress(job, "noise_reduction", 100)
        duration = float(data.get("duration_seconds") or _wav_duration(working_wav))

        enhanced: bytes | None = None
        if config.enhance:
            enhance_input = working_wav
            if config.dereverb:
                _progress(job, "enhance", 10)
                dereverbed_path = workdir / "dereverbed.wav"
                if dereverber is None:
                    _dereverb(working_wav, dereverbed_path)
                else:
                    dereverber(working_wav, dereverbed_path)
                enhance_input = dereverbed_path
            _progress(job, "enhance", 35)
            enhanced_path = workdir / "enhanced.wav"
            if enhancer is None:
                _sidon_enhance(
                    enhance_input,
                    enhanced_path,
                    config.enhance_mix,
                    apply_condenser=not config.studio_chain.enabled,
                )
            else:
                enhancer(enhance_input, enhanced_path, config.enhance_mix)
            enhanced = enhanced_path.read_bytes()

            if config.studio_chain.enabled:
                _progress(job, "enhance", 75)
                polished_path = workdir / "enhanced_polished.wav"
                if polisher is None:
                    _studio_polish(
                        enhanced_path,
                        polished_path,
                        config.studio_chain,
                    )
                else:
                    polisher(enhanced_path, polished_path, config.studio_chain)
                enhanced = polished_path.read_bytes()
            _progress(job, "enhance", 100)

        turns: list[SpeakerTurn] = []
        diarization_fallback = False
        diarization_error: str | None = None
        source_speaker = data.get("source_speaker")
        if config.transcribe or config.separate_speakers:
            if config.separate_speakers:
                _progress(job, "separate_speakers", 15)
            if config.transcribe:
                _progress(job, "transcribe", 10)
            if source_speaker:
                turns = [SpeakerTurn(str(source_speaker), 0.0, duration)]
            else:
                try:
                    turns = diarize_audio(working_wav, diarizer=diarizer)
                except Exception as exc:
                    logger.exception("diarization failed; using one speaker")
                    diarization_fallback = True
                    diarization_error = f"{type(exc).__name__}: {exc}"
                if not turns:
                    diarization_fallback = True
                    turns = [SpeakerTurn("SPEAKER_01", 0.0, duration)]

        transcript = Transcript(speakers=[], segments=[])
        language_passes: dict[str, list[dict[str, object]]] = {}
        transcription_diagnostics: dict[str, object] = {}
        if config.transcribe:
            _progress(job, "transcribe", 40)
            transcript = transcribe_languages(
                working_wav,
                config.transcription_languages,
                config.arabic_dialect,
                transcriber=transcriber,
                language_passes_out=language_passes,
                diagnostics_out=transcription_diagnostics,
            )
            transcript = assign_speakers(transcript, turns)
            transcript = merge_words(transcript)
            if working_wav.is_file() and transcript.segments:
                try:
                    transcript = snap_transcript_to_waveform(transcript, working_wav)
                except Exception:
                    logger.exception("waveform snapping failed; keeping raw timestamps")
            _progress(job, "transcribe", 100)

        roles: dict[str, SpeakerRole] = {
            speaker: "presenter" for speaker in transcript.speakers
        }
        plan = build_cut_plan(transcript, roles) if transcript.segments else []
        kept_duration = sum(
            item.end - item.start for item in plan if item.action == "keep"
        )
        meta = RoughCutMeta(
            source_filename=source_filename,
            duration_seconds=duration,
            fps=data.get("fps", "25"),
            sample_rate=data.get("sample_rate"),
            estimated_duration_seconds=kept_duration,
        )

        music = dialogue = None
        if config.separate_music:
            _progress(job, "separate_music", 15)
            music, dialogue = separate_music(
                working_wav, workdir, separator=separator
            )
            _progress(job, "separate_music", 100)

        speaker_outputs: dict[str, bytes] = {}
        speaker_labels: dict[str, str] = {}
        if config.separate_speakers:
            tracks = gated_speaker_tracks(working_wav, turns)
            speaker_keys = [
                artifact["key"]
                for artifact in data["expected_artifacts"]
                if artifact["kind"] == "stem_speaker"
            ]
            for key, speaker in zip(speaker_keys, sorted(tracks)):
                speaker_outputs[key] = tracks[speaker]
                speaker_labels[key] = speaker
            _progress(job, "separate_speakers", 100)

        outputs = data["outputs"]
        pending_uploads: list[tuple[dict[str, Any], bytes, str, dict[str, Any]]] = []
        for artifact in data["expected_artifacts"]:
            content = _artifact_content(
                artifact,
                source,
                denoised if denoise else None,
                enhanced,
                transcript,
                plan,
                roles,
                meta,
                music,
                dialogue,
                speaker_outputs,
            )
            if content is None:
                continue
            if artifact["kind"] in AUDIO_ARTIFACT_KINDS:
                content = _encode_audio(
                    content,
                    workdir,
                    artifact["format"],
                    Path(artifact["key"]).stem,
                )
            mime = MIME_TYPES.get(artifact["format"], "application/octet-stream")
            logger.info("uploading %s (%d bytes)", artifact["key"], len(content))
            pending_uploads.append(
                (
                    artifact,
                    content,
                    mime,
                    {
                        "key": artifact["key"],
                        "kind": artifact["kind"],
                        "label": _artifact_label(
                            artifact,
                            studio=(
                                config.enhance and config.studio_chain.enabled
                            ),
                            speaker=speaker_labels.get(artifact["key"]),
                        ),
                        "format": artifact["format"],
                        "size_bytes": len(content),
                    },
                )
            )

        def _upload_item(
            item: tuple[dict[str, Any], bytes, str, dict[str, Any]],
        ) -> dict[str, Any]:
            artifact, content, mime, record = item
            _upload(client, outputs[artifact["key"]], content, mime)
            return record

        if pending_uploads:
            with ThreadPoolExecutor(
                max_workers=min(4, len(pending_uploads))
            ) as pool:
                artifacts = list(pool.map(_upload_item, pending_uploads))
        else:
            artifacts = []

    stages = {
        stage: {"status": "completed", "percent": 100}
        for stage in enabled_stages(config)
    }
    for stage in stages:
        _progress(job, stage, 100)

    result_payload: dict[str, object] = {
        "artifacts": artifacts,
        "stages": stages,
        "speaker_roles": roles,
        "diarization": {
            "fallback": diarization_fallback,
            "error": diarization_error,
            "turns": len(turns),
            "speakers": sorted({turn.speaker for turn in turns}),
        },
    }
    if language_passes:
        result_payload["language_passes"] = language_passes
    if transcription_diagnostics:
        speech_regions = transcription_diagnostics.pop("speech_regions", None)
        if speech_regions:
            result_payload["speech_regions"] = speech_regions
        result_payload["transcription_diagnostics"] = transcription_diagnostics
    return result_payload


if __name__ == "__main__":
    logging.basicConfig(
        level=os.getenv("PARECUT_LOG_LEVEL", "INFO"),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    import runpod

    runpod.serverless.start({"handler": handler})
