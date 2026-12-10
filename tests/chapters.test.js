import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chapterKey, inferChapters, inspectChapterPage, readOutline } from '../src/chapters.js';
import { chapterDownloads } from '../src/chapter-downloads.js';

const makePage = (page, rows, printedPage = null) => inspectChapterPage({
  pageHeight: 800,
  printedPage,
  lines: rows.map(([text, size], i) => ({ text, height: size, baseline: 690 - i * 29, part: i })),
}, page);

test('gives parent and child chapters their own WAV boundaries including a mid-page heading', () => {
  const start = { title: 'Bölüm I', page: 3, part: 0, depth: 0 };
  const child = { title: 'Alt bölüm', page: 3, part: 2, depth: 1 };
  const sibling = { title: 'Devam', page: 4, part: 1, depth: 1 };
  const next = { title: 'Bölüm II', page: 8, part: 0, depth: 0 };
  const [opening, first, nested, , last] = chapterDownloads([start, child, sibling, next], 12);
  assert.equal(opening.end, start);
  assert.equal(first.end, next);
  assert.equal(nested.end, sibling);
  assert.deepEqual(last.end, { page: 13, part: 0 });
  assert.deepEqual(chapterDownloads([], 10).map(({ entry, end }) => [entry.page, end.page]), [[1, 9], [9, 11]]);
});

test('reuses valid internal PDF bookmarks, without duplicate or boilerplate links', async () => {
  const chapter = { title: 'Bölüm 1', dest: [1, { name: 'XYZ' }, 0, 690] };
  const items = [
    { ...chapter, items: [
      { title: 'Giriş', dest: [1] },
      { title: 'Anahtar terimler', dest: [2] },
      { title: 'Kıyı', dest: 'kiyi' },
    ] },
    chapter,
    { title: 'Harici link', url: 'https://example.com' },
  ];
  const found = await readOutline({ numPages: 8, getOutline: async () => items, getDestination: async () => [3] });
  assert.deepEqual(found.map(({ title, page, depth }) => [title, page, depth]), [['Bölüm 1', 2, 0], ['Kıyı', 4, 1]]);
});

test('maps printed TOC numbers to PDF pages and excludes the TOC itself', () => {
  const pages = [
    makePage(1, [['İçindekiler / Contents', 19], ['Öykü A ....... 1', 12], ['Öykü B ........ 2', 12], ['Öykü C ........ 3', 12]]),
    makePage(2, [['Öykü A', 20], ['Burada metin ilk öyküyü anlatıyor. Uzun bir cümle daha.', 11]], 1),
    makePage(3, [['Öykü B', 20], ['Burada metin ikinci öyküyü anlatıyor. Uzun bir cümle daha.', 11]], 2),
    makePage(4, [['Öykü C', 20], ['Bu metin üçüncü öyküyü anlatıyor. Uzun bir cümle daha.', 11]], 3),
  ];
  const result = inferChapters(pages);
  assert.equal(result.source, 'contents');
  assert.deepEqual(result.entries.map(({ page }) => page), [2, 3, 4]);
});

test('rejects garbled two-row indexes and keeps real numbered chapter headings', () => {
  const pages = [
    makePage(1, [['CONTENTS', 18], ["THe LOBSTER ‘ 3 - . .... 4", 12], ["Atice’s EvIpENCE . : : <b a .... 3", 12]]),
    makePage(2, [['CHAPTER I', 15], ['DOWN THE RABBIT-HOLE', 14], ['The following paragraph is long enough to look like normal body text.', 11]], 1),
    makePage(3, [['CHAPTER II', 15], ['THE POOL OF TEARS', 15], ['The following paragraph is long enough to look like normal body text.', 11]], 2),
    makePage(4, [['THE POOL OF TEARS', 11], ['The following paragraph is long enough to look like normal body text.', 11]], 3),
  ];
  const result = inferChapters(pages);
  assert.equal(result.source, 'headings');
  assert.deepEqual(result.entries.map(({ page }) => page), [2, 3]);
  assert.match(result.entries[0].title, /DOWN THE RABBIT-HOLE/);
  assert.equal(chapterKey('İKİNCİ BÖLÜM'), chapterKey('ikinci bolum'));
});

test('recognizes number-first contents and nests titles under the section marker', () => {
  const pages = [
    makePage(1, [['1', 15], ['Birinci Bölüm', 10], ['Başlangıç', 10], ['2', 15], ['İlk mektup', 10], ['3', 15], ['İkinci Bölüm', 10], ['Arşiv', 10], ['4', 15], ['Son mektup', 10]]),
    makePage(2, [['Birinci Bölüm', 18], ['Başlangıç', 15], ['Bu paragraf normal okunacak gövde metninin bir parçasıdır.', 11]], 1),
    makePage(3, [['İlk mektup', 18], ['Bu paragraf normal okunacak gövde metninin bir parçasıdır.', 11]], 2),
    makePage(4, [['İkinci Bölüm', 18], ['Arşiv', 15], ['Bu paragraf normal okunacak gövde metninin bir parçasıdır.', 11]], 3),
    makePage(5, [['Son mektup', 18], ['Bu paragraf normal okunacak gövde metninin bir parçasıdır.', 11]], 4),
  ];
  const result = inferChapters(pages);
  assert.equal(result.source, 'contents');
  assert.deepEqual(result.entries.map(({ page, depth }) => [page, depth]), [[2, 0], [3, 1], [4, 0], [5, 1]]);
});

test('keeps a readable title next to an OCR-damaged chapter marker', () => {
  const pages = [
    makePage(1, [['CHAPTER X', 15], ['THE LOBSTER QUADRILLE', 13], ['This longer paragraph serves as body text for the first page.', 11]]),
    makePage(2, [['CHA PTE Re xis', 15], ['-', 1], ['WHO STOLE THE TARTS?', 13], ['This longer paragraph serves as body text for the second page.', 11]]),
    makePage(3, [['CHAPTER XII', 15], ['ALICE’S EVIDENCE', 13], ['This longer paragraph serves as body text for the final page.', 11]]),
  ];
  const result = inferChapters(pages);
  assert.equal(result.entries.length, 3);
  assert.equal(result.entries[1].title, 'WHO STOLE THE TARTS?');
});
