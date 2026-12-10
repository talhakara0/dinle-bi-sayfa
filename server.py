import asyncio
import base64
import json
import logging
import os
from contextlib import asynccontextmanager, contextmanager
from pathlib import Path
from threading import Condition, Event, Lock
from typing import Annotated

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StringConstraints
from starlette.middleware.trustedhost import TrustedHostMiddleware

from narration_emphasis import local_words, prepare_narration
from speech_engine import BACKGROUND, INTERACTIVE, PREFETCH, SpeechCancelled, SpeechStream, pack_wav, priority_playhead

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

def warm_voice():
    try:
        get_voice()
        local_words()
    except Exception:
        logger.exception("Çevrimdışı ses ön hazırlığı yapılamadı")


@asynccontextmanager
async def lifespan(app):
    if os.environ.get("HF_HUB_OFFLINE") == "1":
        app.state.voice_warmup = asyncio.create_task(asyncio.to_thread(warm_voice))
    yield


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])
logger = logging.getLogger("uvicorn.error")
voice = None
model_lock = Lock()
foreground = Condition()
active_foreground = 0


@contextmanager
def narration_slot(priority):
    global active_foreground
    if priority != INTERACTIVE:
        yield
        return
    with foreground:
        active_foreground += 1
    try:
        yield
    finally:
        with foreground:
            active_foreground -= 1
            foreground.notify_all()


def allow_duration_work(cancelled):
    with foreground:
        while active_foreground:
            if cancelled.is_set():
                raise SpeechCancelled()
            foreground.wait(timeout=0.1)
    if cancelled.is_set():
        raise SpeechCancelled()

SpeechText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]

class SpeechRequest(BaseModel):
    text: SpeechText
    purpose: Annotated[str, StringConstraints(pattern=r"^(play|prefetch|export)$")] = "play"


class DurationRequest(BaseModel):
    texts: Annotated[list[SpeechText], Field(min_length=1, max_length=32)]


def check_origin(request: Request) -> None:
    origin = request.headers.get("origin")
    if origin and origin != str(request.base_url).rstrip("/"):
        raise HTTPException(status_code=403)
    if request.headers.get("sec-fetch-site") not in (None, "same-origin"):
        raise HTTPException(status_code=403)


async def while_connected(request, cancelled, operation, *args):
    async def watch():
        while not cancelled.is_set():
            message = await request.receive()
            if message["type"] == "http.disconnect":
                cancelled.set()

    watcher = asyncio.create_task(watch())
    try:
        return await asyncio.to_thread(operation, *args)
    except asyncio.CancelledError:
        cancelled.set()
        raise
    finally:
        watcher.cancel()


@app.post("/api/speech/durations")
async def durations(payload: DurationRequest, request: Request) -> list[int]:
    check_origin(request)
    cancelled = Event()
    try:
        return await while_connected(request, cancelled, plan_sample_counts, payload.texts, cancelled)
    except SpeechCancelled:
        raise HTTPException(status_code=499) from None
    except Exception:
        logger.exception("Kitabın ses süreleri hesaplanamadı")
        raise HTTPException(status_code=503, detail="Ses süreleri hesaplanamadı.") from None


def speech_headers(timings, samples):
    return {
        "Cache-Control": "no-store",
        "X-Word-Timings": base64.b64encode(
            json.dumps(timings, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        ).decode("ascii"),
        "X-Sample-Count": str(samples),
    }


@app.post("/api/speech")
async def speech(payload: SpeechRequest, request: Request) -> Response:
    check_origin(request)
    priority = {"play": INTERACTIVE, "prefetch": PREFETCH, "export": BACKGROUND}[payload.purpose]
    cancelled = Event()
    try:
        wav, timings, sample_count = await while_connected(request, cancelled, synthesize, payload.text, priority, cancelled)
    except SpeechCancelled:
        raise HTTPException(status_code=499) from None
    except Exception:
        logger.exception("Yerel ses üretimi başarısız")
        raise HTTPException(status_code=503, detail="Ses üretilemedi.") from None
    return Response(wav, media_type="audio/wav", headers=speech_headers(timings, sample_count))


@app.post("/api/speech/stream")
async def stream_speech(payload: SpeechRequest, request: Request) -> Response:
    check_origin(request)
    cancelled = Event()

    def open_stream():
        stream = SpeechStream(get_voice(), payload.text, INTERACTIVE, cancelled)
        try:
            return stream, next(stream.chunks)
        except BaseException:
            stream.close()
            raise

    with narration_slot(INTERACTIVE):
        try:
            stream, first = await while_connected(request, cancelled, open_stream)
        except SpeechCancelled:
            raise HTTPException(status_code=499) from None
        except Exception:
            logger.exception("Akış başlatılamadı")
            raise HTTPException(status_code=503, detail="Ses başlatılamadı.") from None

    async def body():
        with narration_slot(INTERACTIVE):
            try:
                yield first
                while chunk := await asyncio.to_thread(next, stream.chunks, None):
                    yield chunk
            finally:
                stream.close()

    return StreamingResponse(body(), media_type="application/octet-stream", headers=speech_headers(
        stream.timings, stream.sample_count,
    ))


def get_voice():
    global voice

    with model_lock:
        if voice is None:
            import torch
            from ema_lightning import EMA

            torch.set_num_threads(min(4, os.cpu_count() or 1))
            logger.info("EMA Lightning hazırlanıyor. İlk çalıştırmada model indirilir.")
            voice = EMA(device="cpu")
            voice._playhead = priority_playhead(voice)
        return voice


def plan_sample_counts(texts: list[str], cancelled=None) -> list[int]:
    from ema_lightning.engine import RATE, batches

    cancelled = cancelled or Event()
    allow_duration_work(cancelled)
    model = get_voice()
    # The pinned EMA release exposes its exact sample plan before vocoding.
    # Use the same chunks, speed, seed and pause rounding as a WAV request.
    spoken = [prepare_narration(text, model._frontend)[0] for text in texts]
    groups = [model._pieces(text, 1.0, 0) for text in spoken]
    engine = model._engine
    pieces = sorted((piece for group in groups for piece in group), key=lambda piece: piece.letters)
    for batch in batches(pieces, 8):
        allow_duration_work(cancelled)
        with engine.lock:
            engine.plan(batch, 1.0)
    return [sum(piece.frames * engine.hop + round(piece.pause * RATE) for piece in group) for group in groups]


def synthesize(text: str, priority=INTERACTIVE, cancelled=None) -> tuple[bytes, list[tuple[str, int, int]], int]:
    with narration_slot(priority):
        stream = SpeechStream(get_voice(), text, priority, cancelled or Event())
        try:
            wav = pack_wav(stream.chunks, stream.rate)
            return wav, stream.timings, stream.sample_count
        finally:
            stream.close()


app.mount("/", StaticFiles(directory=ROOT / "dist", html=True), name="frontend")
