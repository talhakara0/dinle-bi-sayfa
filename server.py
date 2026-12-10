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
from pydantic import BaseModel, StringConstraints
from starlette.middleware.trustedhost import TrustedHostMiddleware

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
voice_lock = Lock()


class SpeechRequest(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]


@app.post("/api/speech")
def speech(payload: SpeechRequest, request: Request) -> Response:
    origin = request.headers.get("origin")
    if origin and origin != str(request.base_url).rstrip("/"):
        raise HTTPException(status_code=403)
    if request.headers.get("sec-fetch-site") not in (None, "same-origin"):
        raise HTTPException(status_code=403)

    try:
        wav, timings = synthesize(payload.text)
    except Exception:
        logger.exception("Yerel ses üretimi başarısız")
        raise HTTPException(status_code=503, detail="Ses üretilemedi.") from None
    encoded_timings = base64.b64encode(
        json.dumps(timings, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    ).decode("ascii")
    return Response(
        wav,
        media_type="audio/wav",
        headers={"Cache-Control": "no-store", "X-Word-Timings": encoded_timings},
    )


def synthesize(text: str) -> tuple[bytes, list[tuple[str, int, int]]]:
    global voice
    import numpy as np

    with voice_lock:
        if voice is None:
            import torch
            from ema_lightning import EMA

            torch.set_num_threads(min(4, os.cpu_count() or 1))
            logger.info("EMA Lightning hazırlanıyor. İlk çalıştırmada model indirilir.")
            voice = EMA(device="cpu")
        result = voice.say(text, seed=0)

    samples = (np.clip(result.audio, -1, 1) * 32767).astype("<i2")
    if not samples.size:
        raise ValueError("Ses modeli boş çıktı üretti.")
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(result.sample_rate)
        wav.writeframes(samples.tobytes())
    timings = [(word.text, round(word.start * 1000), round(word.end * 1000)) for word in result.words]
    return output.getvalue(), timings


app.mount("/", StaticFiles(directory=ROOT / "dist", html=True), name="frontend")
