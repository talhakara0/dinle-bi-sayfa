import { partsInRange } from './chapter-downloads.js';
import { WaveExport, WAV_PART_LIMIT, WAV_HEADER_SIZE } from './wave.js';

export async function prepareWavePart(cursor, end, { readParts, speak, onPage, signal, limit = WAV_PART_LIMIT, wav = new WaveExport() }) {
  const lastPage = end.page - (end.part ? 0 : 1);
  for (let page = cursor.page; page <= lastPage; page += 1) {
    signal.throwIfAborted();
    onPage(page, lastPage);
    const parts = await readParts(page);
    const { from, to } = partsInRange(parts, page, cursor, end);
    for (let part = from; part < to; part += 1) {
      signal.throwIfAborted();
      const blob = (page === cursor.page && part === (cursor.part ?? 0) && cursor.blob) || await speak(parts[part], signal);
      signal.throwIfAborted();
      if (wav.size && wav.size + blob.size - WAV_HEADER_SIZE > limit) {
        return { blob: await wav.finish(), next: { page, part, blob } };
      }
      await wav.add(blob);
    }
  }
  signal.throwIfAborted();
  return { blob: await wav.finish() };
}
