"""Local, open-source speech-to-text using Whisper (via faster-whisper / CTranslate2).

Free and offline after the first model download. Works on CPU; uses the NVIDIA GPU when the
CUDA libraries are available. The browser sends 16 kHz mono WAV, so no ffmpeg/av is needed.
"""
import base64
import io
import logging
import os
import sys
import threading
import time
import types
import wave
from pathlib import Path

import numpy as np

log = logging.getLogger("stt")

# faster-whisper imports PyAV only for decoding audio *files*. PyAV has no build for
# Python 3.15 yet, and we decode WAV ourselves, so a placeholder module is enough.
try:
    import av  # noqa: F401
except ImportError:
    sys.modules["av"] = types.ModuleType("av")


def _add_cuda_dll_dirs():
    """Make pip-installed NVIDIA DLLs (nvidia-cublas-cu12 etc.) visible on Windows."""
    if os.name != "nt":
        return
    site = Path(__file__).parent / ".venv" / "Lib" / "site-packages" / "nvidia"
    for bin_dir in site.glob("*/bin"):
        os.add_dll_directory(str(bin_dir))
        os.environ["PATH"] = str(bin_dir) + os.pathsep + os.environ.get("PATH", "")


_add_cuda_dll_dirs()

from faster_whisper import WhisperModel  # noqa: E402  (must follow the av shim)

# Vocabulary hint: nudges Whisper towards the words and mixed Tamil/English style we expect.
DEFAULT_PROMPT = (
    "SplitByVoice expense splitting in English, Tamil and Tanglish. "
    "Create Kochi Trip group, add Karthi, Priya and Venkat. "
    "Add dinner expense of Rs. 2,000, I paid, split equally."
)

_model = None
_model_info = ""
_lock = threading.Lock()


def _load_model():
    global _model, _model_info
    if _model is not None:
        return _model
    device_pref = os.environ.get("STT_DEVICE", "auto").lower()
    attempts = []
    if device_pref in ("auto", "cuda"):
        attempts.append(("cuda", "float16", os.environ.get("STT_MODEL", "large-v3-turbo")))
    if device_pref in ("auto", "cpu"):
        attempts.append(("cpu", "int8", os.environ.get("STT_MODEL", "small")))
    last_err = None
    for device, compute_type, name in attempts:
        try:
            start = time.time()
            model = WhisperModel(name, device=device, compute_type=compute_type)
            # Run a tiny warm-up so missing CUDA DLLs fail here, not on the first real request.
            list(model.transcribe(np.zeros(16000, dtype=np.float32), language="en")[0])
            _model, _model_info = model, f"{name} on {device} ({compute_type})"
            log.warning("Whisper model ready: %s in %.1fs", _model_info, time.time() - start)
            return _model
        except Exception as err:  # fall back to the next option (e.g. GPU -> CPU)
            last_err = err
            log.warning("Could not use Whisper %s on %s: %s", name, device, err)
    raise RuntimeError(f"Could not load a Whisper model: {last_err}")


def preload():
    """Load the model in the background so the first request is fast."""
    threading.Thread(target=lambda: _safe(_locked_load), daemon=True).start()


def _locked_load():
    with _lock:
        return _load_model()


def _safe(fn):
    try:
        fn()
    except Exception as err:
        log.warning("Model preload failed: %s", err)


def _wav_base64_to_float32(audio_b64):
    with wave.open(io.BytesIO(base64.b64decode(audio_b64))) as wav:
        if wav.getsampwidth() != 2:
            raise ValueError("Expected 16-bit PCM WAV audio")
        channels, rate = wav.getnchannels(), wav.getframerate()
        pcm = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768.0
    if channels > 1:
        pcm = pcm.reshape(-1, channels).mean(axis=1)
    if rate != 16000:  # simple linear resample; the browser already sends 16 kHz
        n = int(len(pcm) * 16000 / rate)
        pcm = np.interp(np.linspace(0, len(pcm), n, endpoint=False), np.arange(len(pcm)), pcm).astype(np.float32)
    return pcm


def transcribe(audio_b64, language=None):
    """Transcribe base64 WAV. `language` is a Whisper code ("en", "ta", ...) or None to auto-detect."""
    audio = _wav_base64_to_float32(audio_b64)
    start = time.time()
    with _lock:
        model = _load_model()
        segments, info = model.transcribe(
            audio,
            language=language or os.environ.get("STT_LANGUAGE") or None,
            beam_size=5,
            initial_prompt=os.environ.get("STT_PROMPT", DEFAULT_PROMPT),
            condition_on_previous_text=False,
        )
        text = " ".join(seg.text.strip() for seg in segments).strip()
    return {
        "text": text,
        "detected_language": info.language,
        "total_time": int((time.time() - start) * 1000),
        "model": _model_info,
    }
