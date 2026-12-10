import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noteContext } from '../src/note-context.js';
import { alignTimings, tokenize } from '../src/word-timing.js';

test('copies only the current Turkish sentence, including a pause after a word', () => {
  const text = 'İlk cümle. İkinci cümle!';
  const tokens = tokenize(text);
  const ranges = alignTimings(tokens, [['ilk', 0, 200], ['cümle', 200, 400], ['ikinci', 600, 900], ['cümle', 950, 1200]]);
  const cue = { page: 3, index: 2, text, tokens, ranges };
  assert.deepEqual(noteContext(3, cue, 0.92), { page: 3, part: 2, time: 0.92, quote: 'İkinci cümle!' });
  assert.equal(noteContext(3, cue, 0.48).quote, 'İlk cümle.');
  assert.deepEqual(noteContext(4, cue, 0.92), { page: 4, quote: '' });
});
