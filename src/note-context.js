import { wordAt } from './word-timing.js';

const sentences = new Intl.Segmenter('tr', { granularity: 'sentence' });

export function noteContext(page, cue, seconds) {
  if (!cue || cue.page !== page) return { page, quote: '' };
  const time = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const milliseconds = time * 1000;
  const range = wordAt(cue.ranges, milliseconds) ?? cue.ranges.findLast((entry) => entry.start <= milliseconds);
  const offset = range ? cue.tokens[range.token].offset : 0;
  const quote = sentences.segment(cue.text).containing(offset)?.segment.trim() ?? '';
  return { page, part: cue.index, time, quote };
}
