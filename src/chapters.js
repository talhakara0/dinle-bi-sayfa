export function chapterKey(text) {
  return text.normalize('NFKD').toLocaleLowerCase('tr').replace(/\p{M}/gu, '')
    .replace(/ı/gu, 'i').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const front = /^(?:icindekiler|table of contents|contents|kapak|cover|telif|copyright|on kapak|arka kapak|bos sayfa|blank page|dizin|index)(?: \d+)?$/u;
const contents = /^(?:icindekiler(?: contents)?|table of contents|contents)(?: continued| devam)?$/u;
const boilerplate = /^(?:chapter outline|bolum kapsami|key terms|anahtar terimler|summary|section summary|chapter summary|ozet|bolum ozeti|review questions|section quiz|short answer|critical thinking questions|further research|references|kaynakca|review exercises|degerlendirme sorulari|answer key|cevap anahtari)$/u;
const marked = /^(?:(?:bolum|chapter|part|kisim|cilt|fas[iı]l|kitap|unit) (?:\d{1,3}|[ivxlcdm]{1,8}|bir|iki|uc|dort|bes|alti|yedi|sekiz|dokuz|on)(?: |$)|(?:\d{1,3}|[ivxlcdm]{1,8}|birinci|ikinci|ucuncu|dorduncu|besinci|altinci|yedinci|sekizinci|dokuzuncu|onuncu) (?:bolum|kisim|kitap|cilt|fas[iı]l)(?: |$))/u;
const roman = /^(?=[IVXLCDM])[IVXLCDM]{1,8}[.:]?$/u;
const bareMarker = /^(?:(?:chapter|bolum|kisim|kitap|part) (?:\d{1,3}|[ivxlcdm]{1,8})|chapter|bolum)$/u;
const pageLeader = /(?:\.{2,}|…+|·{2,}|_{2,})\s*(\d{1,4})\s*$/u;

function validTitle(title) {
  return title.length >= 2 && title.length <= 145 &&
    /\p{L}/u.test(title) && !front.test(chapterKey(title)) && !boilerplate.test(chapterKey(title)) &&
    !/^\p{L}{2,8}:\/\//u.test(title);
}

function cleanTitle(text) {
  return text.replace(/\s+/gu, ' ').trim();
}

function duplicateFree(entries) {
  const seen = new Set();
  return entries.filter(({ title, page }) => {
    const key = `${page}:${chapterKey(title)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function readOutline(document) {
  const outline = await document.getOutline();
  if (!outline?.length) return [];
  const roots = outline.length === 1 && outline[0].items?.length ? outline[0].items : outline;
  const pending = [];
  function visit(items, depth) {
    for (const item of items) {
      if (item.dest && validTitle(cleanTitle(item.title ?? ''))) pending.push({ item, depth });
      if (item.items?.length) visit(item.items, depth + (item.dest ? 1 : 0));
    }
  }
  visit(roots, 0);
  const located = await Promise.all(pending.map(async ({ item, depth }) => {
    try {
      const dest = typeof item.dest === 'string' ? await document.getDestination(item.dest) : item.dest;
      if (!Array.isArray(dest)) return null;
      const ref = dest[0];
      const index = Number.isInteger(ref) ? ref : ref && await document.getPageIndex(ref);
      if (!Number.isInteger(index) || index < 0 || index >= document.numPages) return null;
      const top = { XYZ: dest[3], FitH: dest[2], FitBH: dest[2], FitR: dest[5] }[dest[1]?.name];
      return { title: cleanTitle(item.title), page: index + 1, depth, top };
    } catch {
      return null;
    }
  }));
  const ordered = located.filter(Boolean);
  return duplicateFree(ordered.filter((entry, index) => {
    if (!entry.depth || !/^(?:introduction|giris)$/u.test(chapterKey(entry.title))) return true;
    const parent = ordered.slice(0, index).findLast((previous) => previous.depth < entry.depth);
    return !parent || parent.page !== entry.page;
  }));
}

export function inspectChapterPage(result, page) {
  const { lines, pageHeight, printedPage } = result;
  const bodySizes = lines.filter(({ text, height }) => text.length >= 32 && height > 0)
    .map(({ height }) => height).sort((a, b) => a - b);
  const bodySize = bodySizes[Math.floor(bodySizes.length / 2)] ?? 0;
  const tocHeading = lines.slice(0, 6).some(({ text }) => contents.test(chapterKey(text)));
  const rows = [];
  let dotted = 0;
  for (const line of lines) {
    const leader = line.text.match(pageLeader);
    const plain = tocHeading && line.text.match(/(.{3,}?)\s+(\d{1,4})\s*$/u);
    if (!leader && !plain) continue;
    const title = cleanTitle(leader ? line.text.slice(0, leader.index) : plain[1]);
    const printed = Number(leader ? leader[1] : plain[2]);
    if (leader) dotted += 1;
    const letters = title.match(/\p{L}/gu)?.length ?? 0;
    if (validTitle(title) && letters / title.replace(/\s/gu, '').length >= 0.64 && printed > 0) {
      rows.push({ title, printed });
    }
  }
  // With some designed tables PDF.js yields "page number, title, subtitle" as
  // consecutive lines, even when the printed number sits beside the title.
  const numeric = lines.flatMap((line, index) => /^\d{1,4}$/u.test(line.text)
    ? [{ index, printed: Number(line.text) }] : []);
  const increasing = numeric.filter((number, index) => index === 0 || number.printed > numeric[index - 1].printed).length;
  const leadingNumberToc = numeric.length >= 4 && numeric.length >= lines.length * 0.2 &&
    increasing >= numeric.length * 0.85;
  if (leadingNumberToc) {
    for (const [index, number] of numeric.entries()) {
      const next = numeric[index + 1]?.index ?? lines.length;
      const names = lines.slice(number.index + 1, next).map(({ text }) => cleanTitle(text))
        .filter(validTitle).slice(0, 3);
      const title = names.join(' — ');
      if (validTitle(title) && number.printed > 0) rows.push({ title, printed: number.printed, primary: names[0] });
    }
  }
  const toc = tocHeading || leadingNumberToc || (dotted >= 3 && dotted >= lines.length * 0.22);
  const candidates = [];
  if (!toc) {
    for (const [index, line] of lines.entries()) {
      let title = cleanTitle(line.text);
      const key = chapterKey(title);
      if ((!validTitle(title) && !roman.test(title)) || pageLeader.test(title)) continue;
      const previous = lines[index - 1];
      const following = lines.slice(index + 1, index + 4).find(({ text }) => /[\p{L}\p{N}]/u.test(text));
      const above = previous ? previous.baseline - line.baseline : Infinity;
      const below = following ? line.baseline - following.baseline : Infinity;
      const top = line.baseline > pageHeight * 0.64 || index < 3;
      const bodyHeading = bodySize > 0 && line.height >= bodySize * 1.2;
      const veryLarge = bodySize > 0 && line.height >= bodySize * 1.38;
      const separation = bodySize > 0 && above > bodySize * 1.48 && below > bodySize * 1.26;
      const shortLine = title.split(' ').length <= 13 && !/[.!?…;,]$/u.test(title);
      const child = following ? cleanTitle(following.text) : '';
      const uppercaseChild = child === child.toLocaleUpperCase('tr') && child.split(' ').length > 1;
      const childLooksLikeTitle = validTitle(child) && child.length <= 85 && (!/[.!?…;,]$/u.test(child) || uppercaseChild) &&
        (uppercaseChild || following.height >= (bodySize || line.height) * 1.12) &&
        below > 0 && below < Math.max(bodySize, line.height, following.height) * 4;
      const noisyMarker = index < 3 && !key.includes('page') && /^chapter[a-z]{0,6}$/u.test(key.replace(/ /gu, '')) &&
        !marked.test(key) && childLooksLikeTitle;
      const bare = bareMarker.test(key) || roman.test(title);
      const explicit = (marked.test(key) || noisyMarker) &&
        (shortLine || title.length < 42);
      const romanChapter = roman.test(title) && line.baseline > pageHeight * 0.55 &&
        (childLooksLikeTitle || (veryLarge && separation));
      const prominent = shortLine && (veryLarge || (bodyHeading && title === title.toLocaleUpperCase('tr'))) &&
        (separation || top) && Boolean(following);
      if (explicit || romanChapter || prominent) {
        if (noisyMarker) title = child;
        else if (bare && childLooksLikeTitle) title = `${title} — ${child}`;
        candidates.push({
          title, key: chapterKey(title), aliases: [key, ...(bare && childLooksLikeTitle ? [chapterKey(child)] : [])],
          page, part: line.part, rank: explicit || romanChapter ? 2 : 1,
        });
      }
    }
  }
  return { page, printedPage, toc, tocHeading, rows, candidates };
}

function mostFrequentOffset(pages) {
  const counts = new Map();
  for (const page of pages) {
    if (page.printedPage === null || page.toc) continue;
    const offset = page.page - page.printedPage;
    counts.set(offset, (counts.get(offset) ?? 0) + 1);
  }
  const ordered = [...counts].sort((a, b) => b[1] - a[1]);
  const [offset, count] = ordered[0] ?? [0, 0];
  return count >= 3 && count > (ordered[1]?.[1] ?? 0) * 1.3 ? offset : null;
}

export function inferChapters(pages, labels = []) {
  const opening = pages.slice(0, Math.max(12, Math.ceil(pages.length * 0.18)));
  const start = opening.find(({ tocHeading }) => tocHeading) ?? opening.find(({ toc }) => toc);
  const contentsPages = [];
  if (start) {
    let last = start.page;
    for (const page of pages.slice(start.page - 1)) {
      if (page.page - last > 2) break;
      if (page.toc) {
        contentsPages.push(page);
        last = page.page;
      }
    }
  }
  const allCandidates = pages.flatMap(({ candidates }) => candidates);
  const keys = new Map();
  for (const candidate of allCandidates) {
    for (const key of new Set([candidate.key, ...candidate.aliases])) {
      if (!keys.has(key)) keys.set(key, []);
      keys.get(key).push(candidate);
    }
  }

  if (contentsPages.length) {
    const offset = mostFrequentOffset(pages);
    const normalizedLabels = labels?.length ? labels : [];
    const seenRow = new Set();
    const matched = [];
    let sectionStarted = false;
    const hasGroups = contentsPages.flatMap(({ rows }) => rows)
      .filter(({ primary }) => primary && marked.test(chapterKey(primary))).length >= 2;
    for (const { rows, page: tocPage } of contentsPages) {
      for (const { title, printed, primary } of rows) {
        const key = chapterKey(primary ?? title);
        const row = `${key}:${printed}`;
        if (seenRow.has(row)) continue;
        seenRow.add(row);
        const printedMatch = normalizedLabels.indexOf(String(printed)) + 1;
        const mappedPage = printedMatch || (offset === null ? 0 : printed + offset);
        const hits = keys.get(key)?.filter(({ page }) => page > tocPage) ?? [];
        const hit = hits.find(({ page }) => page === mappedPage) ?? (hits.length === 1 ? hits[0] : null);
        const fallback = mappedPage > tocPage && mappedPage <= pages.length &&
          !pages[mappedPage - 1]?.toc ? mappedPage : 0;
        if (hit || fallback) {
          const opensSection = hasGroups && primary && marked.test(key);
          matched.push({
            title, page: hit?.page ?? fallback, part: hit?.part ?? 0,
            depth: sectionStarted && !opensSection ? 1 : 0,
            byHeading: Boolean(hit),
          });
          sectionStarted ||= Boolean(opensSection);
        }
      }
    }
    const distinctPages = new Set(matched.map(({ page }) => page)).size;
    const matchedByHeading = matched.filter(({ byHeading }) => byHeading).length;
    if (distinctPages >= 3 || (distinctPages >= 2 && matchedByHeading >= 2)) return {
      source: 'contents',
      entries: duplicateFree(matched).sort(compareLocation),
    };
  }

  const explicit = allCandidates.filter(({ rank }) => rank === 2);
  const accepted = explicit.length >= 2 ? explicit : allCandidates.filter((candidate) => {
    const matches = keys.get(candidate.key);
    return matches.length === 1 || candidate.rank === 2;
  });
  const seen = new Set();
  const entries = accepted.filter((candidate) => {
    if (seen.has(candidate.key)) return false;
    seen.add(candidate.key);
    return true;
  }).map(({ title, page, part }) => ({ title, page, part, depth: 0 }));
  const supported = explicit.length >= 2 || new Set(entries.map(({ page }) => page)).size >= 2;
  return { source: 'headings', entries: (supported ? entries : []).sort(compareLocation) };
}

export function compareLocation(left, right) {
  return left.page - right.page || (left.part ?? 0) - (right.part ?? 0);
}

export function locateOutlineTitle(entry, result) {
  const key = chapterKey(entry.title);
  const exact = result.lines.find(({ text }) => chapterKey(text) === key);
  if (exact) return exact.part;
  const near = Number.isFinite(entry.top) ? result.lines.find(({ baseline }) => baseline <= entry.top + 3) : null;
  return near?.part ?? 0;
}
