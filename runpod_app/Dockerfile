# syntax=docker/dockerfile:1
FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1
ENV PIP_NO_CACHE_DIR=1
# pyannote loads known checkpoints with older torch.load semantics;
# torch 2.6+ defaults to weights_only=True.
ENV TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD=1
WORKDIR /worker

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg libsndfile1 libgomp1 git \
    && rm -rf /var/lib/apt/lists/*

RUN ffmpeg -hide_banner -loglevel error -f lavfi \
    -i "sine=frequency=440:duration=0.1" -c:a libmp3lame -b:a 192k \
    -y /tmp/mp3_smoke.mp3 \
    && test -s /tmp/mp3_smoke.mp3 \
    && rm -f /tmp/mp3_smoke.mp3

RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cu128 \
    "torch==2.7.1+cu128" "torchaudio==2.7.1+cu128"

RUN pip install --no-cache-dir --extra-index-url https://download.pytorch.org/whl/cu128 \
    "torch==2.7.1+cu128" \
    "torchaudio==2.7.1+cu128" \
    "runpod==2.1.0" \
    "httpx==0.28.1" \
    "pydantic>=2" \
    "numpy<2" \
    "loguru>=0.5" \
    "appdirs>=1.4,<2.0" \
    "requests>=2.27,<3.0" \
    "soundfile==0.14.0" \
    "deepfilterlib==0.5.6" \
    "whisperx==3.3.1" \
    "pyannote.audio==3.3.2" \
    "demucs==4.1.0" \
    "transformers==4.48.3"

# CTranslate2 loads cuBLAS/cuDNN at runtime from the wheels installed by torch.
ENV LD_LIBRARY_PATH=/usr/local/lib/python3.11/site-packages/nvidia/cublas/lib:/usr/local/lib/python3.11/site-packages/nvidia/cudnn/lib:/usr/local/lib/python3.11/site-packages/nvidia/cuda_runtime/lib:/usr/local/lib/python3.11/site-packages/nvidia/cufft/lib:/usr/local/lib/python3.11/site-packages/nvidia/curand/lib:/usr/local/lib/python3.11/site-packages/nvidia/cusolver/lib:/usr/local/lib/python3.11/site-packages/nvidia/cusparse/lib:/usr/local/lib/python3.11/site-packages/nvidia/nccl/lib:/usr/local/lib/python3.11/site-packages/nvidia/nvrtc/lib

RUN python - <<'PY'
import torch

print("torch", torch.__version__, "cuda", torch.version.cuda)
assert torch.version.cuda, "a CUDA torch build is required"
assert "+cu128" in torch.__version__, f"expected a cu128 wheel, got {torch.__version__}"
PY

# DeepFilterNet pins packaging<24, which conflicts with runpod's
# packaging>=26.3. Its runtime code does not use that pin, so skip dependency
# resolution for the pure-Python package and install its runtime deps above.
RUN pip install --no-cache-dir --no-deps "deepfilternet==0.5.6" \
    && pip install --no-cache-dir "librosa==0.10.1" "resampy==0.4.2"

# Bake model weights into the image so workers do not download them on every
# cold start.
RUN python -c "from df.enhance import init_df; init_df(log_file=None)"

# Sidon v0.1 (MIT code + MIT weights, pinned commit) for multilingual 48 kHz
# speech restoration, plus w2v-BERT 2.0 feature extractor config for offline runs.
RUN python - <<'PY'
from huggingface_hub import snapshot_download
from transformers import SeamlessM4TFeatureExtractor

snapshot_download(
    "sarulab-speech/sidon-v0.1",
    revision="b3b02d8bbd55fdbc410e6e46e76ef95ace4fbf52",
    local_dir="/opt/sidon",
    allow_patterns=[
        "README.md",
        "feature_extractor_cuda.pt",
        "decoder_cuda.pt",
        "feature_extractor_cpu.pt",
        "decoder_cpu.pt",
    ],
)
preprocessor = SeamlessM4TFeatureExtractor.from_pretrained("facebook/w2v-bert-2.0")
preprocessor.save_pretrained("/opt/sidon/preprocessor")
print("Sidon v0.1 weights and preprocessor baked to /opt/sidon")
PY

# Smoke-test Sidon v0.1 TorchScript checkpoints (CPU inference + CUDA archive
# load check) so a broken checkpoint or torch mismatch fails the image build.
RUN python - <<'PY'
import math
import torch
import torchaudio
from transformers import SeamlessM4TFeatureExtractor

# Verify CUDA TorchScript archives deserialize cleanly under this torch build.
torch.jit.load("/opt/sidon/feature_extractor_cuda.pt", map_location="cpu")
torch.jit.load("/opt/sidon/decoder_cuda.pt", map_location="cpu")

fe = torch.jit.load("/opt/sidon/feature_extractor_cpu.pt", map_location="cpu").eval()
decoder = torch.jit.load("/opt/sidon/decoder_cpu.pt", map_location="cpu").eval()
preprocessor = SeamlessM4TFeatureExtractor.from_pretrained("/opt/sidon/preprocessor")

t = torch.arange(48000, dtype=torch.float32) / 48000.0
wav = (0.5 * torch.sin(2.0 * math.pi * 220.0 * t)).view(1, -1)
wav = torchaudio.functional.highpass_biquad(wav, 48000, 50.0)
wav_16k = torchaudio.functional.resample(wav, 48000, 16000)
wav_16k = torch.nn.functional.pad(wav_16k, (0, 24000)).view(-1)
padded = torch.nn.functional.pad(wav_16k, (160, 160))
inputs = preprocessor(padded.numpy(), sampling_rate=16000, return_tensors="pt")
with torch.inference_mode():
    features = fe(inputs["input_features"])["last_hidden_state"]
    out = decoder(features.transpose(1, 2)).view(-1)[:-960][:48000]
assert out.numel() == 48000, f"expected 48000 samples, got {out.numel()}"
print("Sidon v0.1 smoke ok:", tuple(out.shape))
PY

# Verify the condenser voicing, studio finishing, and transcription normalization filters are available in this ffmpeg build.
RUN ffmpeg -hide_banner -loglevel error -y -f lavfi -i "sine=frequency=440:duration=1" \
    -af "highpass=f=65:poles=2,equalizer=f=110:t=q:w=0.85:g=3.50,equalizer=f=300:t=q:w=1.2:g=-2.20,equalizer=f=3200:t=q:w=1.0:g=1.80,treble=g=2.00:f=9500:t=q:w=0.7,deesser=i=0.280:m=0.5:f=0.5,acompressor=threshold=0.11220:ratio=2.80:attack=12.00:release=140.00:makeup=1:knee=3.0:detection=rms,alimiter=limit=0.89125:attack=5:release=50:level=false,loudnorm=I=-15.5:TP=-1.5:LRA=9.0" \
    -ar 48000 -ac 1 /tmp/condenser_smoke.wav \
    && ffmpeg -hide_banner -loglevel error -y -f lavfi -i "sine=frequency=440:duration=1" \
    -af "highpass=f=75:poles=2,agate=threshold=0.01000:ratio=2.00:range=0.25119:attack=10:release=180:knee=3:detection=rms,equalizer=f=120:t=q:w=1:g=2,equalizer=f=320:t=q:w=1:g=-2,equalizer=f=3500:t=q:w=1:g=1.5,deesser=i=0.35:m=0.5:f=0.5,acompressor=threshold=0.126:ratio=2.5:attack=15:release=150:makeup=1:knee=2.5:detection=rms,alimiter=limit=0.891:attack=5:release=50:level=false,loudnorm=I=-16:TP=-1.5:LRA=11" \
    -ar 48000 -ac 1 /tmp/studio_smoke.wav \
    && ffmpeg -hide_banner -loglevel error -y -f lavfi -i "sine=frequency=440:duration=1" \
    -af "dynaudnorm=f=150:g=5:p=0.9:m=15" \
    -ar 16000 -ac 1 /tmp/dynaudnorm_smoke.wav \
    && rm -f /tmp/condenser_smoke.wav /tmp/studio_smoke.wav /tmp/dynaudnorm_smoke.wav

RUN python - <<'PY'
from huggingface_hub import snapshot_download

snapshot_download(
    "mobiuslabsgmbh/faster-whisper-large-v3-turbo",
    allow_patterns=[
        "config.json",
        "preprocessor_config.json",
        "model.bin",
        "tokenizer.json",
        "vocabulary.*",
    ],
    cache_dir="/root/.cache/whisperx",
)

snapshot_download(
    "parseh/whisper-ar-dialectal-ct2",
    local_dir="/opt/whisper-ar-dialectal",
)
PY

RUN python - <<'PY'
from demucs.pretrained import get_model

get_model("htdemucs_ft")
PY

# WhisperX 3.3.1 pins ctranslate2<4.5, but 4.4/4.5 fail on newer glibc with
# "cannot enable executable stack". 4.6.3 works with faster-whisper 1.1.0 and
# ships Blackwell (sm_120) kernels plus CUDA 12.8 runtime support.
RUN pip install --no-cache-dir --no-deps "ctranslate2==4.6.3"
RUN python -c "import ctranslate2, whisperx; print('ctranslate2', ctranslate2.__version__)"
RUN python - <<'PY'
import math, wave
from pathlib import Path
from faster_whisper import WhisperModel

smoke = Path("/tmp/ar_smoke.wav")
rate = 16000
frames = bytearray()
for i in range(rate):
    sample = int(8000 * math.sin(2.0 * math.pi * 440.0 * i / rate))
    frames.extend(sample.to_bytes(2, "little", signed=True))
with wave.open(str(smoke), "wb") as writer:
    writer.setnchannels(1)
    writer.setsampwidth(2)
    writer.setframerate(rate)
    writer.writeframes(bytes(frames))

model = WhisperModel("/opt/whisper-ar-dialectal", device="cpu", compute_type="int8")
segments, _info = model.transcribe(
    str(smoke),
    language="ar",
    beam_size=1,
    condition_on_previous_text=False,
    word_timestamps=True,
    vad_filter=True,
    vad_parameters={"onset": 0.35, "offset": 0.20, "min_silence_duration_ms": 500},
    hallucination_silence_threshold=1.5,
    compression_ratio_threshold=2.2,
)
list(segments)
smoke.unlink(missing_ok=True)
print("Arabic dialect model transcribe + VAD + word_timestamps ready")
PY

RUN python - <<'PY'
import whisperx

whisperx.load_align_model(language_code="en", device="cpu")
PY

# Nemotron-3-Diarization needs transformers 5.x. Keep it in a venv so the
# main stack keeps its transformers pin, but share the CUDA torch build from
# the system environment instead of installing a second copy.
RUN python -m venv --system-site-packages /opt/nemotron
RUN /opt/nemotron/bin/pip install --no-cache-dir \
    "transformers==5.22.1" \
    "numpy<2" \
    "soundfile==0.14.0" \
    "librosa" \
    "accelerate"
RUN /opt/nemotron/bin/python - <<'PY'
import torch
import transformers

print("nemotron torch", torch.__version__, "transformers", transformers.__version__)
assert torch.version.cuda, "Nemotron must share the CUDA torch build"
assert "+cu128" in torch.__version__, f"expected a cu128 wheel, got {torch.__version__}"
PY
COPY runpod_app/nemotron_diarize.py /opt/nemotron/diarize.py

RUN python - <<'PY'
import wave

with wave.open("/tmp/nemotron_smoke.wav", "wb") as writer:
    writer.setnchannels(1)
    writer.setsampwidth(2)
    writer.setframerate(16000)
    writer.writeframes(b"\x00\x00" * 16000)
PY
RUN /opt/nemotron/bin/python /opt/nemotron/diarize.py \
    /tmp/nemotron_smoke.wav /tmp/nemotron_smoke.json \
    && rm -f /tmp/nemotron_smoke.wav /tmp/nemotron_smoke.json

# Isolated venv for UVR De-Reverb (audio-separator) sharing the CUDA torch build.
# Install audio-separator with --no-deps so pip does not compile diffq (no cp311
# wheel / no gcc in python:3.11-slim), pull torchvision (which upgrades torch
# away from cu128), or require numpy>=2 against system librosa/scipy. Only the
# VR-architecture runtime deps missing from the base image are installed here.
RUN python -m venv --system-site-packages /opt/dereverb
RUN /opt/dereverb/bin/pip install --no-cache-dir --no-deps "audio-separator==0.48.0" \
    && /opt/dereverb/bin/pip install --no-cache-dir \
        "onnxruntime>=1.17" \
        "pydub>=0.25" \
        "samplerate==0.2.4" \
        "six>=1.16" \
        "numpy<2"
RUN /opt/dereverb/bin/python - <<'PY'
import librosa
import numpy
import onnxruntime
import samplerate
import torch
from audio_separator.separator import Separator  # noqa: F401

probe = numpy.zeros(4410, dtype=numpy.float32)
librosa.resample(probe, orig_sr=44100, target_sr=22050, res_type="sinc_fastest")
librosa.resample(probe, orig_sr=44100, target_sr=22050, res_type="kaiser_fast")
print(
    "dereverb torch",
    torch.__version__,
    "numpy",
    numpy.__version__,
    "onnxruntime",
    onnxruntime.__version__,
    "samplerate",
    samplerate.__version__,
)
assert torch.version.cuda, "De-reverb must share the CUDA torch build"
assert "+cu128" in torch.__version__, f"expected a cu128 wheel, got {torch.__version__}"
PY
RUN /opt/dereverb/bin/python - <<'PY'
from audio_separator.separator import Separator

sep = Separator(model_file_dir="/opt/dereverb/models")
sep.load_model("UVR-DeEcho-DeReverb.pth")
print("UVR-DeEcho-DeReverb ready")
PY
COPY runpod_app/dereverb.py /opt/dereverb/dereverb.py
RUN ffmpeg -hide_banner -loglevel error -y -f lavfi -i "sine=frequency=440:duration=1" \
    -ar 48000 -ac 1 /tmp/dereverb_smoke.wav \
    && HF_HUB_OFFLINE=1 /opt/dereverb/bin/python /opt/dereverb/dereverb.py \
        /tmp/dereverb_smoke.wav /tmp/dereverb_smoke_out.wav \
    && test -s /tmp/dereverb_smoke_out.wav \
    && rm -f /tmp/dereverb_smoke.wav /tmp/dereverb_smoke_out.wav

ENV HF_HUB_OFFLINE=1
ENV TRANSFORMERS_OFFLINE=1

COPY parecut_engine ./parecut_engine
COPY app/__init__.py ./app/__init__.py
COPY app/demo_data.py ./app/demo_data.py
COPY app/renderers.py ./app/renderers.py
COPY app/services/__init__.py ./app/services/__init__.py
COPY app/services/stages.py ./app/services/stages.py
COPY runpod_app ./runpod_app

CMD ["python", "-u", "-m", "runpod_app.worker"]
