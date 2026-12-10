import { readCache, writeCache } from './local-cache.js';
import { pcmWave } from './wave.js';

const VERSION = 'ema-1.1.2-priority-pcm:v1:';
const prefetches = new Map();

function metadata(response) {
  if (!response.ok) throw new Error('Ses hazırlanamadı. Dinle’ye tekrar bas.');
  const header = response.headers.get('X-Word-Timings');
  return {
    timings: header ? JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(header), (letter) => letter.charCodeAt(0)))) : [],
    samples: Number(response.headers.get('X-Sample-Count')),
  };
}

function fetchSpeech(text, signal, purpose, path = '') {
  return fetch('/api/speech' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, purpose }),
    signal,
  });
}

async function cachedClip(text, signal) {
  const cached = await readCache('audio', VERSION + text);
  signal.throwIfAborted();
  return cached;
}

function remember(text, clip, signal) {
  if (!signal.aborted) void writeCache('audio', VERSION + text, clip, clip.blob.size);
  return clip;
}

export async function completeClip(text, signal, purpose = 'export') {
  const cached = await cachedClip(text, signal);
  if (cached) return cached;
  const response = await fetchSpeech(text, signal, purpose);
  const info = metadata(response);
  const blob = await response.blob();
  signal.throwIfAborted();
  return remember(text, { ...info, blob }, signal);
}

export function prefetchClip(text, signal) {
  if (prefetches.has(text) || signal.aborted) return;
  const controller = new AbortController();
  prefetches.set(text, controller);
  completeClip(text, AbortSignal.any([signal, controller.signal]), 'prefetch').catch(() => {}).finally(() => {
    if (prefetches.get(text) === controller) prefetches.delete(text);
  });
}

export async function openClip(text, signal) {
  const cached = await cachedClip(text, signal);
  if (cached) {
    return { ...cached, async pump(append) {
      const bytes = new Uint8Array(await cached.blob.slice(44).arrayBuffer());
      signal.throwIfAborted();
      append(bytes);
      return cached;
    } };
  }

  // Never make the foreground wait for its own low-priority prefetch.
  prefetches.get(text)?.abort();
  const response = await fetchSpeech(text, signal, 'play', '/stream');
  const info = metadata(response);
  return { ...info, async pump(append) {
    const reader = response.body.getReader();
    const frames = [];
    let pending;
    let sampleCount = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        signal.throwIfAborted();
        if (done) break;
        let bytes = value;
        if (pending !== undefined) {
          bytes = new Uint8Array(value.length + 1);
          bytes[0] = pending;
          bytes.set(value, 1);
        }
        pending = bytes.length % 2 ? bytes.at(-1) : undefined;
        const pcm = pending === undefined ? bytes : bytes.subarray(0, -1);
        if (!pcm.length) continue;
        frames.push(pcm);
        sampleCount += pcm.length / 2;
        append(pcm);
      }
      if (pending !== undefined || sampleCount !== info.samples) throw new Error('Ses akışı tamamlanamadı.');
      return remember(text, { ...info, blob: pcmWave(frames, sampleCount) }, signal);
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  } };
}
