import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NarrationIndex, SAMPLE_RATE } from '../src/narration-index.js';

test('combines all spoken parts, skips textless pages and seeks across page boundaries', () => {
  const index = new NarrationIndex([
    { page: 1, texts: ['Başlık', 'İlk paragraf.'] },
    { page: 2, texts: [] },
    { page: 3, texts: ['Başka bir sayfa.'] },
  ]);
  assert.equal(index.measured, false);
  index.setSamples(1, 0, SAMPLE_RATE * 2);
  index.setSamples(1, 1, SAMPLE_RATE * 3);
  index.setSamples(3, 0, SAMPLE_RATE * 7);
  index.reflow();
  assert.equal(index.measured, true);
  assert.equal(index.duration, 12);
  assert.equal(index.position(2), 5);
  assert.equal(index.position(3, 0, 1.5), 6.5);
  assert.deepEqual(index.locate(2), { page: 1, part: 1, offset: 0 });
  assert.deepEqual(index.locate(6.5), { page: 3, part: 0, offset: 1.5 });
  assert.equal(index.locate(12).page, 3);
});

test('does not create playable positions for a textless document', () => {
  const index = new NarrationIndex([{ page: 1, texts: [] }]);
  assert.equal(index.duration, 0);
  assert.equal(index.locate(0), undefined);
});

test('calibrates unread duration while keeping measured parts at their exact lengths', () => {
  const index = new NarrationIndex([{ page: 1, texts: ['a'.repeat(100), 'b'.repeat(100)] }]);
  const original = index.duration;
  index.setSamples(1, 0, SAMPLE_RATE * 14);
  index.reflow();
  assert.equal(index.progress, 0.5);
  assert.equal(index.position(1, 1), 14);
  assert.ok(index.duration > 14 + original / 2);
  assert.equal(index.measured, false);
  index.setSamples(1, 1, SAMPLE_RATE * 9);
  index.reflow();
  assert.equal(index.progress, 1);
  assert.equal(index.duration, 23);
});
