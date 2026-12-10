import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openSpread } from '../src/book-spread.js';

test('keeps both sides of a spread paired and shows an unpaired final page', () => {
  assert.deepEqual(openSpread(2, 5), { first: 1, last: 2, facing: 1, previous: null, next: 3 });
  assert.deepEqual(openSpread(3, 5), { first: 3, last: 4, facing: 4, previous: 1, next: 5 });
  assert.deepEqual(openSpread(5, 5), { first: 5, last: 5, facing: null, previous: 3, next: null });
  assert.equal(openSpread(1, 1).facing, null);
});

test('uses consecutive individual pages in the narrow layout and PDF view', () => {
  assert.deepEqual(openSpread(2, 4, true), { first: 2, last: 2, facing: null, previous: 1, next: 3 });
});
