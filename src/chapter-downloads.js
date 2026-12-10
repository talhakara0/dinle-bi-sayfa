import { compareLocation } from './chapters.js';

const FALLBACK_PAGES = 8;

export function chapterDownloads(entries, totalPages) {
  const first = { page: 1, part: 0 };
  const endOfBook = { page: totalPages + 1, part: 0 };
  if (!entries.length) {
    return Array.from({ length: Math.ceil(totalPages / FALLBACK_PAGES) }, (_, index) => {
      const page = index * FALLBACK_PAGES + 1;
      const end = Math.min(page + FALLBACK_PAGES, endOfBook.page);
      const title = page + 1 === end ? `Sayfa ${page}` : `Sayfa ${page}–${end - 1}`;
      return { entry: { title, page, part: 0, depth: 0 }, end: { page: end, part: 0 } };
    });
  }

  const ordered = [...entries].sort(compareLocation);
  const ranges = ordered.map((entry, index) => ({
    entry,
    end: ordered.slice(index + 1).find((next) => next.depth <= entry.depth && compareLocation(next, entry) > 0) ?? endOfBook,
  }));
  if (compareLocation(first, ordered[0]) < 0) {
    ranges.unshift({ entry: { title: 'Başlangıç sayfaları', depth: Math.min(...entries.map(({ depth }) => depth)), ...first }, end: ordered[0] });
  }
  return ranges;
}

export function partsInRange(parts, page, start, end) {
  const from = page === start.page ? start.part ?? 0 : 0;
  const to = page === end.page ? end.part ?? 0 : parts.length;
  return { from, to: Math.min(to, parts.length) };
}
