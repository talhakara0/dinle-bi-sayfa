const words = new Intl.Segmenter('tr', { granularity: 'word' });

export function tokenize(text) {
  return Array.from(words.segment(text), ({ segment, index, isWordLike }) => ({
    text: segment, offset: index, word: isWordLike,
  }));
}

function normalized(text) {
  return text.normalize('NFKC').toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}]/gu, '');
}

// Anchor unchanged words, then assign in-between speech (such as “yirmi beş”)
// to the corresponding source span (such as “25”).
export function alignTimings(tokens, spoken) {
  const source = tokens.flatMap((token, index) => token.word ? [index] : []);
  const writtenKeys = source.map((index) => normalized(tokens[index].text));
  const spokenKeys = spoken.map(([word]) => normalized(word));
  const rows = Array.from({ length: source.length + 1 }, () => new Uint16Array(spoken.length + 1));
  for (let i = source.length - 1; i >= 0; i -= 1) {
    for (let j = spoken.length - 1; j >= 0; j -= 1) {
      rows[i][j] = writtenKeys[i] === spokenKeys[j]
        ? 1 + rows[i + 1][j + 1]
        : Math.max(rows[i + 1][j], rows[i][j + 1]);
    }
  }
  const anchors = [[-1, -1]];
  let i = 0;
  let j = 0;
  while (i < source.length && j < spoken.length) {
    if (writtenKeys[i] === spokenKeys[j]) {
      anchors.push([i, j]);
      i += 1;
      j += 1;
    } else if (rows[i + 1][j] >= rows[i][j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  anchors.push([source.length, spoken.length]);

  const ranges = [];
  for (let a = 1; a < anchors.length; a += 1) {
    const [left, first] = anchors[a - 1];
    const [right, last] = anchors[a];
    const slots = right - left - 1;
    const sounds = last - first - 1;
    for (let slot = 0; slot < slots && sounds > 0; slot += 1) {
      const from = first + 1 + Math.floor(slot * sounds / slots);
      const to = first + Math.max(Math.ceil((slot + 1) * sounds / slots), 1);
      ranges.push({ token: source[left + 1 + slot], start: spoken[from][1], end: spoken[to][2] });
    }
    if (right < source.length) {
      ranges.push({ token: source[right], start: spoken[last][1], end: spoken[last][2] });
    }
  }
  return ranges;
}

export function wordAt(ranges, milliseconds) {
  return ranges.findLast((range) => range.start <= milliseconds && milliseconds < range.end);
}
