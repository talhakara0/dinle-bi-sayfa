"""Prioritized local EMA generation. Only small CPU stages are non-preemptible."""
import io
import queue
import threading
import wave
from dataclasses import dataclass

import numpy as np

from narration_emphasis import emphasis_intervals, prepare_narration, amplify_segment


INTERACTIVE = 0
PREFETCH = 1
BACKGROUND = 2
CANCELLED = object()


class SpeechCancelled(Exception):
    pass


def priority_playhead(model):
    from ema_lightning.engine import WINDOW
    from ema_lightning.scheduler import Playhead, Request

    class PriorityPlayhead(Playhead):
        def submit(self, pieces, speed, first=WINDOW, priority=INTERACTIVE):
            request = Request(pieces, speed, first)
            request.priority = priority
            if not pieces:
                request.finish()
                return request
            with self.cond:
                self.inbox.append(request)
                if self.thread is None:
                    self.thread = threading.Thread(target=self._loop, name="ema-playhead", daemon=True)
                    self.thread.start()
                self.cond.notify()
            return request

        def _think(self, size):
            self._prioritize(self.sentences)
            super()._think(size)

        def _decode(self, size):
            self._prioritize(self.windows)
            super()._decode(size)

        @staticmethod
        def _prioritize(work):
            if len(work) > 1 and any(row[0].priority for row in work):
                ordered = sorted(work, key=lambda row: row[0].priority)
                work.clear()
                work.extend(ordered)

    return PriorityPlayhead(model._engine, model._list_batch)


@dataclass
class SpeechStream:
    model: object
    text: str
    priority: int
    cancelled: threading.Event

    def __post_init__(self):
        from ema_lightning.engine import FIRST_WINDOW, RATE
        self.rate = RATE
        self.normalized, self.emphasis = prepare_narration(self.text, self.model._frontend)
        self.request = self.model._playhead.submit(
            self.model._pieces(self.normalized, 1.0, 0), 1.0, FIRST_WINDOW, self.priority,
        )
        self.timings = []
        self.sample_count = 0
        self.chunks = self._pcm()

    def close(self):
        self.cancelled.set()
        self.request.cancel()
        self.request.outbox.put(CANCELLED)

    def _audio(self):
        from ema_lightning.scheduler import DONE
        while not self.cancelled.is_set():
            try:
                item = self.request.outbox.get(timeout=0.1)
            except queue.Empty:
                continue
            if item is DONE:
                return
            if item is CANCELLED:
                break
            if isinstance(item, BaseException):
                raise item
            yield item.float().cpu().numpy()
        raise SpeechCancelled()

    def _pcm(self):
        from ema_lightning.api import _words
        from ema_lightning.engine import RATE

        source = self._audio()
        first = next(source, None)
        if first is None:
            raise ValueError("Ses modeli boş çıktı üretti.")
        words = _words(self.request.pieces)
        self.timings = [(word.text, round(word.start * 1000), round(word.end * 1000)) for word in words]
        self.sample_count = sum(
            piece.frames * self.model._engine.hop + round(piece.pause * RATE)
            for piece in self.request.pieces
        )
        # Keep a word crossing an output boundary together so the fade and
        # clipping headroom are identical to the downloadable WAV.
        intervals = list(emphasis_intervals(words, self.normalized, self.emphasis, self.rate))
        processed = 0
        pending = first
        while len(pending):
            cut = processed + len(pending)
            if any(start < cut < end for start, end in intervals):
                chunk = next(source, None)
                if chunk is not None:
                    pending = np.concatenate((pending, chunk))
                    continue
            yield self._encode(pending, processed, intervals)
            processed = cut
            pending = next(source, None)
            if pending is None:
                break
        if processed != self.sample_count:
            raise RuntimeError("Üretilen ses beklenen uzunlukla eşleşmedi.")

    def _encode(self, audio, offset, intervals):
        end = offset + len(audio)
        for start, stop in intervals:
            if start >= offset and stop <= end:
                amplify_segment(audio[start - offset:stop - offset], self.rate)
        return (np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes()


def pack_wav(chunks, rate):
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        for chunk in chunks:
            wav.writeframesraw(chunk)
    return output.getvalue()
