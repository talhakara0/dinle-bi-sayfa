import base64
import io
import json
import logging
import os
import wave
from pathlib import Path
from threading import Lock
from typing import Annotated

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StringConstraints
from starlette.middleware.trustedhost import TrustedHostMiddleware

from narration_emphasis import emphasize_audio, prepare_narration

ROOT = Path(__file__).resolve().parent
os.environ["XDG_CACHE_HOME"] = str(ROOT / ".cache")
os.environ.setdefault("HF_HOME", str(ROOT / ".cache" / "huggingface"))
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")

model_cache = Path(os.environ.get("HF_HUB_CACHE", str(Path(os.environ["HF_HOME"]) / "hub")))
ema_cache = model_cache / "models--canberkkkkkk--ema-lightning"
main_ref = ema_cache / "refs" / "main"
if main_ref.is_file():
    snapshot = ema_cache / "snapshots" / main_ref.read_text().strip()
    if all((snapshot / name).is_file() for name in ("ema.pt", "decoder.pt")):
        os.environ.setdefault("HF_HUB_OFFLINE", "1")

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])
logger = logging.getLogger("uvicorn.error")
voice = None
model_lock = Lock()
speech_lock = Lock()

SpeechText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]

class SpeechRequest(BaseModel):
    text: SpeechText


class DurationRequest(BaseModel):
    texts: Annotated[list[SpeechText], Field(min_length=1, max_length=32)]


def check_origin(request: Request) -> None:
    origin = request.headers.get("origin")
    if origin and origin != str(request.base_url).rstrip("/"):
        raise HTTPException(status_code=403)
    if request.headers.get("sec-fetch-site") not in (None, "same-origin"):
        raise HTTPException(status_code=403)


@app.post("/api/speech/durations")
def durations(payload: DurationRequest, request: Request) -> list[int]:
    check_origin(request)
    try:
        return plan_sample_counts(payload.texts)
    except Exception:
        logger.exception("Kitabın ses süreleri hesaplanamadı")
        raise HTTPException(status_code=503, detail="Ses süreleri hesaplanamadı.") from None


@app.post("/api/speech")
def speech(payload: SpeechRequest, request: Request) -> Response:
    check_origin(request)
    try:
        wav, timings, sample_count = synthesize(payload.text)
    except Exception:
        logger.exception("Yerel ses üretimi başarısız")
        raise HTTPException(status_code=503, detail="Ses üretilemedi.") from None
    encoded_timings = base64.b64encode(
        json.dumps(timings, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    ).decode("ascii")
    return Response(
        wav,
        media_type="audio/wav",
        headers={
            "Cache-Control": "no-store",
            "X-Word-Timings": encoded_timings,
            "X-Sample-Count": str(sample_count),
        },
    )


def get_voice():
    global voice

    with model_lock:
        if voice is None:
            import torch
            from ema_lightning import EMA

            torch.set_num_threads(min(4, os.cpu_count() or 1))
            logger.info("EMA Lightning hazırlanıyor. İlk çalıştırmada model indirilir.")
            voice = EMA(device="cpu")
        return voice


def plan_sample_counts(texts: list[str]) -> list[int]:
    from ema_lightning.engine import RATE, batches

    model = get_voice()
    # The pinned EMA release exposes its exact sample plan before vocoding.
    # Use the same chunks, speed, seed and pause rounding as a WAV request.
    spoken = [prepare_narration(text, model._frontend)[0] for text in texts]
    groups = [model._pieces(text, 1.0, 0) for text in spoken]
    engine = model._engine
    pieces = sorted((piece for group in groups for piece in group), key=lambda piece: piece.letters)
    for batch in batches(pieces, 8):
        with engine.lock:
            engine.plan(batch, 1.0)
    return [sum(piece.frames * engine.hop + round(piece.pause * RATE) for piece in group) for group in groups]


def synthesize(text: str) -> tuple[bytes, list[tuple[str, int, int]], int]:
    import numpy as np

    model = get_voice()
    spoken, emphasized = prepare_narration(text, model._frontend)
    with speech_lock:
        result = model.say(spoken, seed=0)

    audio = emphasize_audio(result.audio, result.sample_rate, result.words, spoken, emphasized)
    samples = (np.clip(audio, -1, 1) * 32767).astype("<i2")
    if not samples.size:
        raise ValueError("Ses modeli boş çıktı üretti.")
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(result.sample_rate)
        wav.writeframes(samples.tobytes())
    timings = [(word.text, round(word.start * 1000), round(word.end * 1000)) for word in result.words]
    return output.getvalue(), timings, samples.size


app.mount("/", StaticFiles(directory=ROOT / "dist", html=True), name="frontend")
