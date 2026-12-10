import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alignTimings, tokenize, wordAt } from '../src/word-timing.js';

test('finds Turkish words while preserving punctuation and source offsets', () => {
  const text = 'İlk sayfa, Nermin’e ait!';
  const tokens = tokenize(text);
  assert.equal(tokens.map((token) => token.text).join(''), text);
  assert.deepEqual(tokens.filter((token) => token.word).map((token) => token.offset), [0, 4, 11, 20]);
});

test('maps expanded numbers to one source token and preserves the next word', () => {
  const tokens = tokenize('İlk 25 sayfa.');
  const timed = alignTimings(tokens, [['ilk', 0, 120], ['yirmi', 130, 240], ['beş', 240, 330], ['sayfa', 350, 500]]);
  assert.equal(tokens[wordAt(timed, 290).token].text, '25');
  assert.equal(tokens[wordAt(timed, 361).token].text, 'sayfa');
  assert.equal(wordAt(timed, 342), undefined);
  assert.deepEqual(alignTimings(tokens, []), []);
});
