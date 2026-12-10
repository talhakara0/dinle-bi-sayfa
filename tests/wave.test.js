import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WaveExport } from '../src/wave.js';
import { prepareWavePart } from '../src/wav-download.js';

function wave(rate, samples) {
  const buffer = Buffer.alloc(44 + samples.length * 2);
  for (const [key, offset] of [['RIFF', 0], ['WAVEfmt ', 8], ['data', 36]]) buffer.write(key, offset);
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((value, index) => buffer.writeInt16LE(value, 44 + index * 2));
  return new Blob([buffer]);
}

test('joins audio frames in order and adjusts both WAV lengths', async () => {
  const result = new WaveExport();
  await result.add(wave(48000, [2, -3]));
  await result.add(wave(48000, [5]));
  const output = Buffer.from(await result.finish().arrayBuffer());
  assert.equal(output.readUInt32LE(4), 42);
  assert.equal(output.readUInt32LE(40), 6);
  assert.deepEqual([44, 46, 48].map((offset) => output.readInt16LE(offset)), [2, -3, 5]);
});

test('rejects mismatched rates, invalid chunks and an empty export', async () => {
  const result = new WaveExport();
  assert.throws(() => result.finish(), /metin bulunamadı/);
  await assert.rejects(result.add(new Blob(['invalid'])), /PCM WAV/);
  await result.add(wave(48000, [2]));
  await assert.rejects(result.add(wave(24000, [5])), /birleştirilemiyor/);
});

test('splits a section at the byte budget, keeping both boundary paragraphs exactly once', async () => {
  const requested = [];
  const options = {
    limit: 4,
    signal: new AbortController().signal,
    onPage() {},
    readParts: async (page) => ({ 2: [1, 2, 3], 3: [4, 5] })[page],
    speak: async (value) => {
      requested.push(value);
      return wave(48000, [value]);
    },
  };
  const end = { page: 3, part: 1 };
  const first = await prepareWavePart({ page: 2, part: 1 }, end, options);
  assert.deepEqual([first.next.page, first.next.part], [3, 0]);
  const second = await prepareWavePart(first.next, end, options);
  assert.equal(second.next, undefined);
  assert.deepEqual(requested, [2, 3, 4]);
  const bytes = (await Promise.all([first, second].map(async ({ blob }) => Buffer.from(await blob.arrayBuffer()))));
  assert.deepEqual(bytes.map((buffer) => buffer.readUInt32LE(40)), [4, 2]);
  assert.deepEqual([bytes[0].readInt16LE(44), bytes[0].readInt16LE(46), bytes[1].readInt16LE(44)], [2, 3, 4]);
});
