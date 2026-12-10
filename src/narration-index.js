export const SAMPLE_RATE = 48_000;
const ESTIMATE_PRIOR = 180 * SAMPLE_RATE;

export function estimateSamples(text) {
  return Math.round(Math.max(0.25, text.length / 14.2) * SAMPLE_RATE);
}

export class NarrationIndex {
  #pages = new Map();
  #parts = [];

  constructor(pages) {
    for (const { page, texts } of pages) {
      const entries = texts.map((text, part) => ({
        page, part, start: 0,
        estimate: estimateSamples(text),
      }));
      if (entries.length) {
        this.#pages.set(page, entries);
        this.#parts.push(...entries);
      }
    }
    this.reflow();
  }

  reflow() {
    let knownParts = 0;
    let knownSamples = 0;
    let knownEstimate = 0;
    for (const entry of this.#parts) {
      if (entry.samples === undefined) continue;
      knownParts += 1;
      knownSamples += entry.samples;
      knownEstimate += entry.estimate;
    }
    const scale = (knownSamples + ESTIMATE_PRIOR) / (knownEstimate + ESTIMATE_PRIOR);
    let totalSamples = 0;
    for (const entry of this.#parts) {
      const samples = entry.samples ?? Math.round(entry.estimate * scale);
      entry.start = totalSamples / SAMPLE_RATE;
      entry.length = samples / SAMPLE_RATE;
      totalSamples += samples;
    }
    this.duration = totalSamples / SAMPLE_RATE;
    this.measured = knownParts === this.#parts.length;
    this.progress = this.#parts.length ? knownParts / this.#parts.length : 0;
  }

  setSamples(page, part, samples) {
    if (!Number.isSafeInteger(samples) || samples < 0) return;
    const entry = this.#pages.get(page)?.[part];
    if (!entry) return;
    entry.samples = samples;
  }

  position(page, part = 0, withinPart = 0) {
    const entry = this.#pages.get(page)?.[part];
    if (entry) return entry.start + Math.min(entry.length, Math.max(0, withinPart));
    return this.#parts.find((item) => item.page > page)?.start ?? this.duration;
  }

  locate(time) {
    if (!this.duration) return;
    const target = Math.min(Math.max(0, time), Math.max(0, this.duration - 1 / SAMPLE_RATE));
    let low = 0;
    let high = this.#parts.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const item = this.#parts[middle];
      if (item.start + item.length <= target) low = middle + 1;
      else high = middle;
    }
    const { page, part, start } = this.#parts[low];
    return { page, part, offset: target - start };
  }
}
