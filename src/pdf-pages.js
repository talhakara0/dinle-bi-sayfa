const sentenceSplitter = new Intl.Segmenter('tr', { granularity: 'sentence' });

export async function readPdfPage(document, number) {
  const page = await document.getPage(number);
  const { items } = await page.getTextContent();
  return { page, ...splitPage(items, number, page.view[3] - page.view[1]) };
}

function splitPage(items, number, pageHeight) {
  const lines = [];
  let line = '';
  let baseline = 0;
  let height = 0;
  for (const item of items) {
    if (!('str' in item)) continue;
    if (item.str.trim()) {
      if (!line.trim()) baseline = item.transform[5];
      height = Math.max(height, item.height);
    }
    line += item.str;
    if (item.hasEOL) {
      if (line.trim()) lines.push({ text: line.trim(), baseline, height });
      line = '';
      height = 0;
    }
  }
  if (line.trim()) lines.push({ text: line.trim(), baseline, height });

  const edgeLines = lines.filter(({ baseline }) => baseline < pageHeight * 0.1 || baseline > pageHeight * 0.88);
  const edge = edgeLines.find(({ text }) => /^\d{1,4}$/u.test(text));
  const runningHeader = edgeLines.find(({ text }) =>
    text === text.toLocaleUpperCase('tr') && /^\d{1,4}\p{L}|\p{L}\d{1,4}$/u.test(text));
  const embedded = runningHeader?.text.match(/^(\d{1,4})|(?<=\p{L})(\d{1,4})$/u);
  const printedPage = edge ? Number(edge.text) : embedded ? Number(embedded[1] ?? embedded[2]) : null;

  // A page number printed alone at the edge is not narration.
  if (lines[0]?.text === String(number)) lines.shift();
  if (lines.at(-1)?.text === String(number)) lines.pop();

  const paragraphs = [];
  let paragraph = [];
  let previous;
  for (const current of lines) {
    if (previous && previous.height && current.height) {
      const gap = previous.baseline - current.baseline;
      const startsParagraph = gap > 2.25 * Math.max(previous.height, current.height);
      const followsHeading = previous.height > 1.3 * current.height && gap > previous.height;
      if (startsParagraph || followsHeading) {
        paragraphs.push(paragraph);
        paragraph = [];
      }
    }
    paragraph.push(current);
    previous = current;
  }
  if (paragraph.length) paragraphs.push(paragraph);
  const parts = [];
  for (const paragraphLines of paragraphs) {
    for (const item of paragraphLines) item.part = parts.length;
    parts.push(...splitParagraph(paragraphLines.map(({ text }) => text).join('\n')));
  }
  return { parts, lines, pageHeight, printedPage };
}

function splitParagraph(paragraph) {
  const text = paragraph
    .replace(/\u00ad/gu, '')
    .replace(/(\p{L})-\n(?=\p{Ll})/gu, '$1')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!/[\p{L}\p{N}]/u.test(text)) return [];
  const parts = [];
  let current = '';
  for (const { segment } of sentenceSplitter.segment(text)) {
    if (current && current.length + segment.length > 480) {
      parts.push(current.trim());
      current = '';
    }
    for (const word of segment.trim().split(/\s+/u)) {
      if (current && current.length + word.length + 1 > 480) {
        parts.push(current.trim());
        current = '';
      }
      // A malformed PDF may contain a long token with no spaces.
      if (word.length > 480) {
        if (current) parts.push(current.trim());
        const pieces = Array.from(word);
        while (pieces.length > 240) parts.push(pieces.splice(0, 240).join(''));
        current = pieces.join('') + ' ';
      } else {
        current += word + ' ';
      }
    }
  }
  if (current) parts.push(current.trim());
  return parts;
}
