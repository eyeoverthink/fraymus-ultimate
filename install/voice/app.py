"""Fraymus Ultimate (agent tools, stage 3): NOMAD's voice service, fraymus_voice.

Speech out (Kokoro, falling back to Piper) and speech in (faster-whisper small.en), on the CPU, using model files
that already exist on this machine and are mounted read-only:

  /models/studio/kokoro/kokoro-v1.0.onnx, voices-v1.0.bin     (fraymus-video-studio's Kokoro)
  /models/studio/piper/*.onnx (+ .onnx.json)                   (fraymus-video-studio's Piper voices)
  /models/hf-hub/models--Systran--faster-whisper-small.en/...  (Hugging Face cache)

It never downloads anything (HF_HUB_OFFLINE=1) and never writes to those folders.

  GET  /health              which engines loaded
  POST /tts  {text, voice?} audio/wav; headers X-TTS-Engine, X-TTS-Voice, X-Audio-Seconds
  POST /stt  <audio bytes>  {"text", "language", "seconds"}
"""
from __future__ import annotations

import glob
import io
import json
import os
import tempfile
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

STUDIO = os.environ.get("VOICE_STUDIO_DIR", "/models/studio")
HF_HUB = os.environ.get("VOICE_HF_HUB", "/models/hf-hub")
KOKORO_VOICE = os.environ.get("KOKORO_VOICE", "af_heart")
PIPER_VOICE = os.environ.get("PIPER_VOICE", "en_US-lessac-high")
WHISPER_MODEL = os.environ.get("WHISPER_MODEL", "small.en")
MAX_TEXT = int(os.environ.get("VOICE_MAX_TEXT", 2000))
MAX_AUDIO_BYTES = int(os.environ.get("VOICE_MAX_AUDIO", 25 * 1024 * 1024))
THREADS = int(os.environ.get("VOICE_THREADS", 4))

_lock = threading.Lock()  # one synthesis or transcription at a time: predictable CPU use
_engines: dict = {}


def _kokoro():
    if "kokoro" not in _engines:
        import onnxruntime as ort
        from kokoro_onnx import Kokoro

        # onnxruntime starts one thread per core by default (24 on this machine); keep it to the container's CPUs
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = THREADS
        opts.inter_op_num_threads = 1
        session = ort.InferenceSession(
            os.path.join(STUDIO, "kokoro", "kokoro-v1.0.onnx"), opts, providers=["CPUExecutionProvider"]
        )
        _engines["kokoro"] = Kokoro.from_session(session, os.path.join(STUDIO, "kokoro", "voices-v1.0.bin"))
    return _engines["kokoro"]


def piper_path(voice: str | None = None) -> str | None:
    want = voice or PIPER_VOICE
    exact = os.path.join(STUDIO, "piper", f"{want}.onnx")
    if os.path.exists(exact):
        return exact
    found = sorted(glob.glob(os.path.join(STUDIO, "piper", "*.onnx")))
    return found[0] if found else None


def _piper(path: str):
    key = f"piper:{path}"
    if key not in _engines:
        try:
            from piper_tts import PiperVoice  # piper-tts >= 1.3 name
        except ImportError:
            from piper import PiperVoice

        _engines[key] = PiperVoice.load(path)
    return _engines[key]


def whisper_dir() -> str | None:
    snaps = glob.glob(os.path.join(HF_HUB, f"models--Systran--faster-whisper-{WHISPER_MODEL}", "snapshots", "*", "model.bin"))
    return os.path.dirname(sorted(snaps)[0]) if snaps else None


def _whisper():
    if "whisper" not in _engines:
        from faster_whisper import WhisperModel

        path = whisper_dir()
        if not path:
            raise RuntimeError(f"faster-whisper {WHISPER_MODEL} is not in {HF_HUB}")
        _engines["whisper"] = WhisperModel(path, device="cpu", compute_type="int8", cpu_threads=THREADS, local_files_only=True)
    return _engines["whisper"]


def to_wav(samples, rate: int) -> bytes:
    import numpy as np

    pcm = (np.clip(np.asarray(samples, dtype="float32"), -1.0, 1.0) * 32767).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm.tobytes())
    return buf.getvalue()


def wav_seconds(data: bytes) -> float:
    with wave.open(io.BytesIO(data)) as w:
        return w.getnframes() / float(w.getframerate())


def clean_text(text: str) -> str:
    # markdown that should not be read aloud
    import re

    t = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", text)  # images
    t = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", t)  # links -> their text
    t = re.sub(r"```.*?```", " (code omitted) ", t, flags=re.S)
    t = re.sub(r"[`*_#>|]+", " ", t)
    return re.sub(r"\s+", " ", t).strip()[:MAX_TEXT]


def synthesize(text: str, voice: str | None = None, kokoro=None, piper=None) -> tuple[bytes, str, str]:
    """Kokoro first; Piper if Kokoro is missing or fails. Returns (wav, engine, voice)."""
    text = clean_text(text)
    if not text:
        raise ValueError("no text to speak")
    errors = []
    try:
        k = kokoro() if kokoro else _kokoro()
        kv = voice if voice and not voice.startswith("en_") else KOKORO_VOICE
        samples, rate = k.create(text, voice=kv, speed=1.0, lang="en-us")
        return to_wav(samples, rate), "kokoro", kv
    except Exception as e:  # noqa: BLE001 - any Kokoro failure falls back to Piper
        errors.append(f"kokoro: {e}")
    try:
        path = piper_path(voice if voice and voice.startswith("en_") else None)
        if not path:
            raise RuntimeError("no Piper voice found")
        pv = piper(path) if piper else _piper(path)
        buf = io.BytesIO()
        with wave.open(buf, "wb") as w:
            if hasattr(pv, "synthesize_wav"):
                pv.synthesize_wav(text, w)
            else:
                pv.synthesize(text, w)
        return buf.getvalue(), "piper", os.path.basename(path)[:-5]
    except Exception as e:  # noqa: BLE001
        errors.append(f"piper: {e}")
    raise RuntimeError("; ".join(errors))


def transcribe(data: bytes, model=None) -> dict:
    if not data:
        raise ValueError("no audio")
    m = model or _whisper()
    with tempfile.NamedTemporaryFile(suffix=".audio", dir="/tmp") as f:
        f.write(data)
        f.flush()
        segments, info = m.transcribe(f.name, language="en", beam_size=5, vad_filter=True)
        text = " ".join(s.text.strip() for s in segments).strip()
    return {"text": text, "language": getattr(info, "language", "en"), "seconds": round(getattr(info, "duration", 0.0), 2)}


def health() -> dict:
    return {
        "kokoro": os.path.exists(os.path.join(STUDIO, "kokoro", "kokoro-v1.0.onnx")),
        "piper": piper_path() is not None,
        "whisper": whisper_dir() is not None,
        "whisper_model": WHISPER_MODEL,
        "device": "cpu",
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "fraymus-voice"

    def log_message(self, fmt, *args):  # no request contents in logs
        pass

    def _json(self, code: int, body: dict):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _body(self, limit: int) -> bytes | None:
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > limit:
            return None
        return self.rfile.read(n)

    def do_GET(self):
        if self.path == "/health":
            return self._json(200, {"ok": True, **health()})
        self._json(404, {"message": "not found"})

    def do_POST(self):
        try:
            if self.path == "/tts":
                raw = self._body(64 * 1024)
                if raw is None:
                    return self._json(413, {"message": "text too long or missing"})
                req = json.loads(raw or b"{}")
                t0 = time.time()
                with _lock:
                    wav, engine, voice = synthesize(str(req.get("text", "")), req.get("voice"))
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Length", str(len(wav)))
                self.send_header("X-TTS-Engine", engine)
                self.send_header("X-TTS-Voice", voice)
                self.send_header("X-Audio-Seconds", f"{wav_seconds(wav):.2f}")
                self.send_header("X-Elapsed-Seconds", f"{time.time() - t0:.2f}")
                self.end_headers()
                self.wfile.write(wav)
                return
            if self.path == "/stt":
                raw = self._body(MAX_AUDIO_BYTES)
                if raw is None:
                    return self._json(413, {"message": "audio too large or missing"})
                with _lock:
                    return self._json(200, transcribe(raw))
            self._json(404, {"message": "not found"})
        except ValueError as e:
            self._json(422, {"message": str(e)})
        except Exception as e:  # noqa: BLE001
            self._json(500, {"message": f"{type(e).__name__}: {str(e)[:200]}"})


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("PORT", 8080))), Handler).serve_forever()
