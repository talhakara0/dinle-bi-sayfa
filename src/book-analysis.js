import { compareLocation, inferChapters, inspectChapterPage, locateOutlineTitle, readOutline } from './chapters.js';
import { estimateSamples, NarrationIndex, SAMPLE_RATE } from './narration-index.js';
import { readPdfPage } from './pdf-pages.js';

// The cache key tracks the pinned voice and the PDF text segmentation.
const CACHE_PREFIX = 'dinle:sure:ema-1.1.2:v4:';
const PDF_BATCH = 4;
const SPEECH_BATCH = 32;

function storedSamples(key, count) {
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(saved) && saved.length === count && saved.every(validSample)) return saved;
  } catch {
    // Private browsing or unavailable storage does not prevent timing.
  }
  return Array(count).fill(null);
}

function validSample(value) {
  return value === null || (Number.isSafeInteger(value) && value >= 0);
}

function spreadAcross(length, count) {
  return Array.from({ length: count }, (_, index) => Math.floor((index + 0.5) * length / count));
}

async function readPage(document, page) {
  return readPdfPage(document, page).catch(() => ({
    parts: [], lines: [], pageHeight: 0, printedPage: null,
  }));
}

async function sampleBook(document, signal, estimate) {
  const count = document.numPages > 40 ? 16 : 0;
  const sampled = new Map();
  const numbers = spreadAcross(document.numPages, count).map((index) => index + 1);
  for (let start = 0; start < numbers.length; start += PDF_BATCH) {
    signal.throwIfAborted();
    await Promise.all(numbers.slice(start, start + PDF_BATCH).map(async (page) => {
      sampled.set(page, await readPage(document, page));
    }));
  }
  signal.throwIfAborted();
  if (count) {
    const samples = [...sampled.values()].flatMap(({ parts }) => parts)
      .reduce((total, part) => total + estimateSamples(part), 0);
    if (samples) estimate(samples / SAMPLE_RATE * document.numPages / count);
  }
  return sampled;
}

async function measureBook(pages, bookKey, index, signal, onUpdate) {
  const jobs = pages.flatMap(({ page, texts }) => texts.map((text, part) => ({ page, part, text })));
  const key = CACHE_PREFIX + bookKey;
  const planned = storedSamples(key, jobs.length);
  const pending = [];
  jobs.forEach(({ page, part }, item) => {
    if (planned[item] === null) pending.push(item);
    else index.setSamples(page, part, planned[item]);
  });
  index.reflow();
  onUpdate(index);
  if (!pending.length) return;

  // The first batch represents the whole book, including later chapters.
  const calibration = new Set(spreadAcross(pending.length, Math.min(pending.length, SPEECH_BATCH))
    .map((index) => pending[index]));
  const order = [...calibration, ...pending.filter((item) => !calibration.has(item))];
  let dirty = false;
  let lastSave = Date.now();
  function save() {
    if (!dirty) return;
    try {
      const existing = storedSamples(key, jobs.length);
      localStorage.setItem(key, JSON.stringify(planned.map((value, item) => value ?? existing[item])));
    } catch {
      // The measurements are still available in this tab.
    }
    dirty = false;
    lastSave = Date.now();
  }

  try {
    for (let start = 0; start < order.length; start += SPEECH_BATCH) {
      signal.throwIfAborted();
      const batch = order.slice(start, start + SPEECH_BATCH);
      const response = await fetch('/api/speech/durations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ texts: batch.map((item) => jobs[item].text) }),
        signal,
      });
      if (!response.ok) throw new Error('Kitabın kesin süresi hesaplanamadı.');
      const samples = await response.json();
      if (!Array.isArray(samples) || samples.length !== batch.length ||
          !samples.every((value) => value !== null && validSample(value))) {
        throw new Error('Ses süreleri eksik geldi.');
      }
      batch.forEach((item, offset) => {
        const { page, part } = jobs[item];
        planned[item] = samples[offset];
        index.setSamples(page, part, samples[offset]);
      });
      dirty = true;
      if (Date.now() - lastSave >= 12_000 || start + SPEECH_BATCH >= order.length) save();
      signal.throwIfAborted();
      index.reflow();
      onUpdate(index);
    }
  } finally {
    save();
  }
}

export async function analyzeBook(document, bookKey, signal, callbacks) {
  const [outline, sampled] = await Promise.all([
    readOutline(document).catch(() => []),
    sampleBook(document, signal, callbacks.estimate),
  ]);
  signal.throwIfAborted();
  if (outline.length) {
    callbacks.chapters({
      source: 'outline', entries: outline.map((item) => ({ ...item, part: 0 })).sort(compareLocation), complete: false,
    });
  }

  const outlinePages = new Map();
  for (const item of outline) {
    if (!outlinePages.has(item.page)) outlinePages.set(item.page, []);
    outlinePages.get(item.page).push(item);
  }

  const pages = [];
  const metadata = [];
  for (let start = 1; start <= document.numPages; start += PDF_BATCH) {
    signal.throwIfAborted();
    const numbers = Array.from({ length: Math.min(PDF_BATCH, document.numPages - start + 1) }, (_, offset) => start + offset);
    const results = await Promise.all(numbers.map((page) => sampled.get(page) ?? readPage(document, page)));
    signal.throwIfAborted();
    results.forEach((result, offset) => {
      const page = numbers[offset];
      pages.push({ page, texts: result.parts });
      if (outline.length) {
        for (const entry of outlinePages.get(page) ?? []) entry.part = locateOutlineTitle(entry, result);
      } else {
        metadata.push(inspectChapterPage(result, page));
      }
    });
  }

  const labels = outline.length ? [] : await document.getPageLabels().catch(() => []);
  signal.throwIfAborted();
  const chapters = outline.length ? { source: 'outline', entries: outline.sort(compareLocation) } : inferChapters(metadata, labels);
  callbacks.chapters({ ...chapters, complete: true });
  await measureBook(pages, bookKey, new NarrationIndex(pages), signal, callbacks.timeline);
}
