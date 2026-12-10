import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import './style.css';
import { alignTimings, tokenize, wordAt } from './word-timing.js';
import { WaveExport } from './wave.js';
import { noteContext } from './note-context.js';
import { loadNotes, pdfKey, saveBookNote } from './note-store.js';
import { recordVoice, releaseMicrophone } from './voice-note.js';
import { openSpread } from './book-spread.js';

GlobalWorkerOptions.workerSrc = workerUrl;

const ids = [
  'welcome', 'drop', 'choose', 'replace', 'example', 'file', 'file-status',
  'reader', 'filename', 'previous', 'next', 'page-input', 'page-total',
  'page-canvas', 'sheet', 'play', 'speed', 'player-status', 'reset', 'page-text',
  'download-clip', 'download-book', 'download-book-label', 'download-status',
  'elapsed', 'seek', 'duration',
  'add-note', 'view-notes', 'note-count', 'note-editor', 'note-form', 'close-editor',
  'note-location', 'note-quote', 'note-body', 'note-error', 'save-note',
  'notes-dialog', 'notes-empty', 'notes-list', 'notes-status',
  'record-note', 'remove-recording', 'recording-preview', 'recording-status', 'note-audio',
  'view-mode', 'reading-surface', 'spread', 'active-leaf', 'active-folio',
  'facing-leaf', 'facing-folio', 'facing-text',
  'player-title', 'player-page', 'volume',
  'pagination', 'book-details', 'spread-toggle',
];
const ui = Object.fromEntries(ids.map((id) => [id, document.getElementById(id)]));
const audio = new Audio();
const sentenceSplitter = new Intl.Segmenter('tr', { granularity: 'sentence' });
const narrow = matchMedia('(max-width: 780px)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

let book;
let bookId;
let pageNumber = 1;
let visiblePage;
let renderVersion = 0;
let canvasVersion = 0;
let loadVersion = 0;
let run;
let latestClip;
let exportJob;
let notes = [];
let draft;
let recording;
let showOriginal = false;
let showSpread = false;
let pageTurn;
const pageCache = new Map();

function setStatus(element, message) {
  element.textContent = message;
}

function setFileStatus(message) {
  setStatus(ui['file-status'], message);
  ui['file-status'].hidden = !message;
}

function updateControls() {
  const isReady = Boolean(visiblePage?.parts.length);
  ui.play.disabled = !isReady && !run;
  ui.play.textContent = run ? (run.paused ? 'Devam et' : 'Duraklat') : 'Dinle';
  ui.reset.hidden = !run;
}

function clockTime(seconds) {
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function updateTimeline() {
  const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
  ui.seek.disabled = !duration;
  ui.seek.max = duration;
  ui.seek.value = duration ? audio.currentTime : 0;
  setStatus(ui.elapsed, clockTime(audio.currentTime));
  setStatus(ui.duration, clockTime(duration));
  ui.seek.setAttribute('aria-valuetext', `${ui.elapsed.textContent} / ${ui.duration.textContent}`);
}

function stopReading() {
  run?.controller.abort();
  run = undefined;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  updateTimeline();
  ui['page-text'].querySelector('.current')?.classList.remove('current');
  updateControls();
}

function downloadFile(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function splitPage(items, number) {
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

  // A page number printed alone at the edge is not narration.
  if (lines[0]?.text === String(number)) lines.shift();
  if (lines.at(-1)?.text === String(number)) lines.pop();

  const paragraphs = [];
  let paragraph = '';
  let previous;
  for (const current of lines) {
    if (previous && previous.height && current.height) {
      const gap = previous.baseline - current.baseline;
      const startsParagraph = gap > 2.25 * Math.max(previous.height, current.height);
      const followsHeading = previous.height > 1.3 * current.height && gap > previous.height;
      if (startsParagraph || followsHeading) {
        paragraphs.push(paragraph);
        paragraph = '';
      }
    }
    paragraph += (paragraph ? '\n' : '') + current.text;
    previous = current;
  }
  if (paragraph) paragraphs.push(paragraph);
  return paragraphs.flatMap(splitParagraph);
}

function splitParagraph(paragraph) {
  const text = paragraph
    .replace(/\u00ad/gu, '')
    .replace(/(\p{L})-\n(?=\p{Ll})/gu, '$1')
    .replace(/\s+/gu, ' ')
    .trim();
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

function getPage(number) {
  if (!pageCache.has(number)) {
    const entry = book.getPage(number).then(async (page) => {
      const { items } = await page.getTextContent();
      return { page, parts: splitPage(items, number) };
    });
    pageCache.set(number, entry);
    entry.catch(() => {
      if (pageCache.get(number) === entry) pageCache.delete(number);
    });
    if (pageCache.size > 6) pageCache.delete(pageCache.keys().next().value);
  }
  return pageCache.get(number);
}

function textBlocks(parts) {
  if (!parts.length) {
    const status = document.createElement('p');
    status.className = 'empty-leaf';
    status.textContent = 'Bu sayfada seçilebilir metin bulunamadı.';
    return [status];
  }
  return parts.map((part, order) => {
    const paragraph = document.createElement('p');
    if (order === 0 && part.length < 60 && !/[.!?…]/u.test(part)) paragraph.className = 'leaf-heading';
    paragraph.append(...tokenize(part).map((token, index) => {
      if (!token.word) return document.createTextNode(token.text);
      const word = document.createElement('span');
      word.dataset.token = index;
      word.textContent = token.text;
      return word;
    }));
    return paragraph;
  });
}

async function renderOriginal(page) {
  const version = ++canvasVersion;
  try {
    const base = page.getViewport({ scale: 1 });
    const width = Math.min(ui.sheet.clientWidth, 1000);
    const scale = (width / base.width) * Math.min(devicePixelRatio, 2);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.id = 'page-canvas';
    canvas.setAttribute('aria-label', `${page.pageNumber}. PDF sayfası önizlemesi`);
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    await page.render({ canvas, viewport }).promise;
    if (version !== canvasVersion) return;
    ui['page-canvas'].replaceWith(canvas);
    ui['page-canvas'] = canvas;
  } catch (error) {
    if (version === canvasVersion) {
      console.error('PDF önizlemesi oluşturulamadı.', error);
      setStatus(ui['player-status'], 'PDF önizlemesi açılamadı.');
    }
  }
}

function singlePageMode() {
  return !showSpread || narrow.matches || showOriginal;
}

function updateSpread() {
  if (!book) return;
  const { facing } = openSpread(pageNumber, book.numPages, singlePageMode());
  const version = renderVersion;
  ui['spread-toggle'].hidden = narrow.matches || showOriginal || book.numPages < 2;
  ui['facing-leaf'].hidden = facing === null;
  ui['reading-surface'].classList.toggle('two-pages', facing !== null);
  ui.spread.classList.toggle('single-page', facing === null);
  ui.spread.prepend(ui[facing !== null && facing < pageNumber ? 'facing-leaf' : 'active-leaf']);
  ui['facing-text'].replaceChildren();
  if (facing === null) return;
  ui['facing-folio'].textContent = facing;
  ui['facing-folio'].setAttribute('aria-label', `Sayfa ${facing}’e git`);
  ui['facing-folio'].onclick = () => navigate(facing);
  getPage(facing).then(({ parts }) => {
    if (version === renderVersion && !ui['facing-leaf'].hidden) {
      ui['facing-text'].replaceChildren(...textBlocks(parts));
      ui['facing-text'].scrollTop = 0;
    }
  }).catch(() => {
    if (version === renderVersion) setStatus(ui['facing-text'], 'Bu sayfa açılamadı.');
  });
}

async function showPage(number) {
  const from = pageNumber;
  const version = ++renderVersion;
  canvasVersion += 1;
  pageNumber = number;
  visiblePage = undefined;
  ui['page-input'].value = number;
  ui['page-total'].textContent = `/ ${book.numPages}`;
  ui['active-folio'].textContent = number;
  setStatus(ui['player-page'], `Sayfa ${number} · Türkçe`);
  ui.previous.disabled = number === 1;
  ui.next.disabled = number === book.numPages;
  ui['page-text'].replaceChildren();
  updateControls();
  updateSpread();
  setStatus(ui['player-status'], 'Sayfa açılıyor…');

  try {
    const result = await getPage(number);
    if (version !== renderVersion) return;
    ui['page-text'].replaceChildren(...textBlocks(result.parts));
    ui['page-text'].scrollTop = 0;
    pageTurn?.cancel();
    if (number !== from && !showOriginal && !reducedMotion.matches) {
      const side = number > from ? 1 : -1;
      pageTurn = ui['active-leaf'].animate([
        { opacity: 0.64, transform: `perspective(950px) rotateY(${side * 7}deg)` },
        { opacity: 1, transform: 'perspective(950px) rotateY(0)' },
      ], { duration: 250, easing: 'ease-out' });
    }
    visiblePage = result;
    if (showOriginal) void renderOriginal(result.page);
    setStatus(ui['player-status'], result.parts.length ? '' : 'Bu sayfada seçilebilir metin bulunamadı.');
    updateControls();
    return result;
  } catch (error) {
    if (version !== renderVersion) return;
    console.error('PDF sayfası işlenemedi.', error);
    setStatus(ui['player-status'], 'Bu sayfa açılamadı. Başka bir sayfa seçebilirsin.');
    updateControls();
  }
}

async function openBook(data, name) {
  const version = ++loadVersion;
  stopReading();
  setFileStatus('PDF açılıyor…');
  let task;
  try {
    const bytes = await data();
    const key = await pdfKey(bytes);
    if (version !== loadVersion) return;
    task = getDocument({
      data: bytes,
      cMapUrl: '/pdf-assets/cmaps/',
      standardFontDataUrl: '/pdf-assets/standard_fonts/',
      wasmUrl: '/pdf-assets/wasm/',
      iccUrl: '/pdf-assets/iccs/',
      isEvalSupported: false,
    });
    const loaded = await task.promise;
    if (version !== loadVersion) {
      await task.destroy();
      return;
    }
    const oldBook = book;
    let stored = [];
    let storageWarning = '';
    try {
      stored = await loadNotes(key);
    } catch {
      storageWarning = 'Tarayıcıdaki notlar açılamadı.';
    }
    if (version !== loadVersion) {
      await task.destroy();
      return;
    }
    stopReading();
    exportJob?.abort();
    latestClip = undefined;
    ui['download-clip'].disabled = true;
    bookId = key;
    notes = stored;
    setStatus(ui['notes-status'], storageWarning);
    ui['notes-status'].hidden = !storageWarning;
    renderNotes();
    book = loaded;
    pageCache.clear();
    ui.filename.textContent = name.replace(/\.pdf$/iu, '');
    setStatus(ui['book-details'], `PDF · ${loaded.numPages} sayfa`);
    setStatus(ui['player-title'], ui.filename.textContent);
    ui['page-input'].max = loaded.numPages;
    ui.welcome.hidden = true;
    ui.reader.hidden = false;
    ui.replace.hidden = false;
    ui.pagination.hidden = false;
    setFileStatus('');
    const firstPage = showPage(1);
    if (oldBook) void oldBook.loadingTask.destroy().catch(() => {});
    await firstPage;
  } catch (error) {
    if (task) void task.destroy().catch(() => {});
    if (version !== loadVersion) return;
    setFileStatus(error?.name === 'PasswordException'
      ? 'Bu PDF şifreli. Kilidi açılmış bir PDF seç.'
      : 'PDF açılamadı. Geçerli bir PDF dosyası seçip tekrar dene.');
  }
}

function openFile(file) {
  if (file) void openBook(async () => new Uint8Array(await file.arrayBuffer()), file.name);
}

function navigate(value) {
  if (!book) return;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > book.numPages || number === pageNumber) {
    ui['page-input'].value = pageNumber;
    return;
  }
  stopReading();
  void showPage(number);
}

function queuedAudio(part, signal) {
  const pending = fetch('/api/speech', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: part }),
    signal,
  }).then(async (response) => {
    if (!response.ok) throw new Error('Ses hazırlanamadı. Tekrar denemek için Dinle’ye bas.');
    const header = response.headers.get('X-Word-Timings');
    const timings = header ? JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(header), (letter) => letter.charCodeAt(0)))) : [];
    return { blob: await response.blob(), timings };
  });
  // Preloaded requests may finish or abort before the player awaits them.
  pending.catch(() => {});
  return pending;
}

async function exportBook() {
  if (exportJob) {
    exportJob.abort();
    return;
  }
  if (!book) return;
  const name = ui.filename.textContent;
  const count = book.numPages;
  const job = new AbortController();
  exportJob = job;
  const { signal } = job;
  const wav = new WaveExport();
  ui['download-status'].hidden = false;
  setStatus(ui['download-book-label'], 'İndirmeyi iptal et');
  try {
    for (let number = 1; number <= count; number += 1) {
      signal.throwIfAborted();
      setStatus(ui['download-status'], `Sayfa ${number} / ${count} seslendiriliyor…`);
      const { parts } = await getPage(number);
      for (const part of parts) {
        signal.throwIfAborted();
        const { blob } = await queuedAudio(part, signal);
        await wav.add(blob);
      }
    }
    signal.throwIfAborted();
    downloadFile(wav.finish(), `${name}.wav`);
    setStatus(ui['download-status'], 'Kitabın WAV dosyası hazır.');
  } catch (error) {
    setStatus(ui['download-status'], signal.aborted ? 'İndirme iptal edildi.' : error.message);
  } finally {
    exportJob = undefined;
    setStatus(ui['download-book-label'], 'Kitabı WAV indir');
  }
}

function followWords(paragraph, ranges) {
  let frame;
  let highlighted;
  const draw = () => {
    const current = wordAt(ranges, audio.currentTime * 1000);
    const next = current ? paragraph.querySelector(`[data-token="${current.token}"]`) : null;
    if (next !== highlighted) {
      highlighted?.classList.remove('spoken');
      next?.classList.add('spoken');
      if (next) {
        const transcript = ui['page-text'];
        const frame = transcript.getBoundingClientRect();
        const bounds = next.getBoundingClientRect();
        if (bounds.bottom > frame.bottom || bounds.top < frame.top) {
          transcript.scrollTop += bounds.top - frame.top - 15;
        }
      }
      highlighted = next;
    }
    frame = requestAnimationFrame(draw);
  };
  draw();
  return () => {
    cancelAnimationFrame(frame);
    highlighted?.classList.remove('spoken');
  };
}

function waitForResume(session) {
  const { signal } = session.controller;
  signal.throwIfAborted();
  if (!session.paused) return Promise.resolve();
  return new Promise((resolve, reject) => {
    function resume() {
      signal.removeEventListener('abort', abort);
      resolve();
    }
    function abort() {
      session.resume = undefined;
      reject(signal.reason);
    }
    session.resume = resume;
    signal.addEventListener('abort', abort, { once: true });
  });
}

function waitForAudio(signal) {
  return new Promise((resolve, reject) => {
    function cleanup() {
      audio.removeEventListener('ended', ended);
      audio.removeEventListener('error', error);
      signal.removeEventListener('abort', abort);
    }
    function ended() {
      cleanup();
      resolve();
    }
    function error() {
      cleanup();
      reject(new Error('Ses oynatılamadı.'));
    }
    function abort() {
      cleanup();
      reject(signal.reason);
    }
    audio.addEventListener('ended', ended, { once: true });
    audio.addEventListener('error', error, { once: true });
    signal.addEventListener('abort', abort, { once: true });
  });
}

function followingPart(source, number, parts, index, signal) {
  if (index + 1 < parts.length) {
    return Promise.resolve({ number, index: index + 1, clip: queuedAudio(parts[index + 1], signal) });
  }

  const next = (async () => {
    for (let target = number + 1; target <= source.numPages; target += 1) {
      signal.throwIfAborted();
      const result = await getPage(target);
      signal.throwIfAborted();
      if (result.parts.length) {
        return { number: target, index: 0, clip: queuedAudio(result.parts[0], signal) };
      }
    }
  })();
  next.catch(() => {});
  return next;
}

async function playFromPage(firstIndex = 0, startAt = 0) {
  if (!visiblePage?.parts.length) return;
  const source = book;
  stopReading();
  const session = { controller: new AbortController(), paused: false, active: false };
  run = session;
  const { signal } = session.controller;
  updateControls();

  let entry = { number: pageNumber, index: firstIndex, clip: queuedAudio(visiblePage.parts[firstIndex], signal) };
  try {
    while (entry) {
      signal.throwIfAborted();
      if (entry.number !== pageNumber) {
        if (!await showPage(entry.number)) {
          throw new Error('Sonraki sayfa açılamadı.');
        }
        signal.throwIfAborted();
      }
      setStatus(ui['player-status'], `${entry.number}. sayfanın sesi hazırlanıyor…`);
      const { blob, timings } = await entry.clip;
      await waitForResume(session);
      signal.throwIfAborted();
      latestClip = { blob, name: `${ui.filename.textContent} - sayfa ${entry.number} bölüm ${entry.index + 1}.wav` };
      ui['download-clip'].disabled = false;

      const objectUrl = URL.createObjectURL(blob);
      const paragraph = ui['page-text'].children[entry.index];
      const text = visiblePage.parts[entry.index];
      const tokens = tokenize(text);
      const ranges = alignTimings(tokens, timings);
      session.cue = { text, tokens, ranges, page: entry.number, index: entry.index };
      paragraph?.classList.add('current');
      if (paragraph) {
        const transcript = ui['page-text'];
        transcript.scrollTop += paragraph.getBoundingClientRect().top - transcript.getBoundingClientRect().top;
      }
      let stopFollowing;
      try {
        audio.src = objectUrl;
        audio.playbackRate = Number(ui.speed.value);
        if (startAt > 0) {
          audio.currentTime = startAt;
          startAt = 0;
        }
        session.active = true;
        if (paragraph) stopFollowing = followWords(paragraph, ranges);
        const ended = waitForAudio(signal);
        ended.catch(() => {});
        try {
          await audio.play();
        } catch (error) {
          signal.throwIfAborted();
          if (error.name !== 'NotAllowedError' && !session.paused) throw error;
          session.paused = true;
          updateControls();
          setStatus(ui['player-status'], 'Sesi başlatmak için Devam et’e bas.');
        }
        if (!session.paused) setStatus(ui['player-status'], `${entry.number}. sayfa okunuyor.`);
        const next = followingPart(source, entry.number, visiblePage.parts, entry.index, signal);
        await ended;
        entry = await next;
      } finally {
        session.active = false;
        stopFollowing?.();
        paragraph?.classList.remove('current');
        URL.revokeObjectURL(objectUrl);
      }
    }
    signal.throwIfAborted();
    setStatus(ui['player-status'], 'Okuma tamamlandı.');
  } catch (error) {
    if (!signal.aborted) setStatus(ui['player-status'], error.message || 'Okuma sırasında bir sorun oluştu.');
  } finally {
    if (run === session) stopReading();
  }
}

function togglePlayback() {
  if (!run) {
    void playFromPage();
    return;
  }
  const session = run;
  session.paused = !session.paused;
  if (session.paused) {
    audio.pause();
    setStatus(ui['player-status'], 'Duraklatıldı.');
  } else if (session.active) {
    audio.play().then(() => {
      if (run === session && !session.paused) setStatus(ui['player-status'], `${pageNumber}. sayfa okunuyor.`);
    }).catch(() => {
      if (run !== session || session.paused) return;
      session.paused = true;
      updateControls();
      setStatus(ui['player-status'], 'Ses başlatılamadı. Devam et’e tekrar bas.');
    });
  } else {
    session.resume?.();
    session.resume = undefined;
    setStatus(ui['player-status'], 'Ses hazırlanıyor…');
  }
  updateControls();
}

function locationLabel(note) {
  return `Sayfa ${note.page}${note.time === undefined ? '' : ` · Bölüm ${note.part + 1} · ${clockTime(note.time)}`}`;
}

function renderNotes() {
  setStatus(ui['note-count'], notes.length);
  ui['notes-empty'].hidden = Boolean(notes.length);
  ui['notes-list'].replaceChildren(...notes.map((note) => {
    const item = document.createElement('li');
    const location = document.createElement('strong');
    location.textContent = locationLabel(note);
    item.append(location);
    if (note.quote) {
      const quote = document.createElement('blockquote');
      quote.textContent = note.quote;
      item.append(quote);
    }
    if (note.body) {
      const body = document.createElement('p');
      body.textContent = note.body;
      item.append(body);
    }
    if (note.voice) {
      const voice = document.createElement('button');
      voice.type = 'button';
      voice.className = 'text-button';
      voice.textContent = 'Sesli notu dinle';
      voice.addEventListener('click', () => {
        showVoice(ui['note-audio'], note.voice);
        ui['note-audio'].play().catch(() => {});
      });
      item.append(voice);
    }
    const jump = document.createElement('button');
    jump.type = 'button';
    jump.className = 'text-button';
    jump.textContent = note.part === undefined ? 'Sayfaya git' : 'Buradan dinle';
    jump.addEventListener('click', () => void openNotePosition(note));
    item.append(jump);
    return item;
  }));
}

async function openNotePosition(note) {
  ui['notes-dialog'].close();
  stopReading();
  const target = note.page === pageNumber && visiblePage ? visiblePage : await showPage(note.page);
  if (note.part !== undefined && target?.parts[note.part]) void playFromPage(note.part, note.time);
}

function openNoteEditor() {
  if (!book) return;
  draft = noteContext(pageNumber, run?.cue, audio.currentTime);
  if (run && !run.paused) togglePlayback();
  setStatus(ui['note-location'], locationLabel(draft));
  setStatus(ui['note-quote'], draft.quote);
  ui['note-quote'].hidden = !draft.quote;
  ui['note-form'].reset();
  setStatus(ui['note-error'], '');
  ui['note-editor'].showModal();
}

async function saveNote(event) {
  event.preventDefault();
  if (!draft || ui['save-note'].disabled) return;
  const body = ui['note-body'].value.trim();
  if (!body && !draft.voice) {
    setStatus(ui['note-error'], 'Bir not yaz veya ses kaydet.');
    return;
  }
  const note = { ...draft, body, book: bookId, id: crypto.randomUUID(), created: Date.now() };
  ui['save-note'].disabled = true;
  try {
    await saveBookNote(note);
    if (note.book !== bookId) return;
    notes.push(note);
    renderNotes();
    ui['note-editor'].close();
    draft = undefined;
  } catch {
    setStatus(ui['note-error'], 'Not kaydedilemedi. Tarayıcıdaki depolama ayarını kontrol et.');
  } finally {
    ui['save-note'].disabled = false;
  }
}

function showVoice(player, blob) {
  player.pause();
  if (player.src) URL.revokeObjectURL(player.src);
  player.removeAttribute('src');
  player.hidden = !blob;
  if (blob) player.src = URL.createObjectURL(blob);
  else player.load();
}

async function toggleRecording() {
  if (recording) {
    ui['record-note'].disabled = true;
    recording.stop();
    return;
  }
  const edit = draft;
  if (!edit) return;
  ui['record-note'].disabled = true;
  ui['save-note'].disabled = true;
  setStatus(ui['recording-status'], 'Mikrofon izni bekleniyor…');
  try {
    if (!navigator.mediaDevices?.getUserMedia || !globalThis.MediaRecorder) {
      throw new Error('Bu tarayıcı ses kaydını desteklemiyor.');
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (draft !== edit || !ui['note-editor'].open) {
      releaseMicrophone(stream);
      return;
    }
    recording = recordVoice(stream);
    ui['record-note'].textContent = 'Kaydı durdur';
    ui['record-note'].disabled = false;
    setStatus(ui['recording-status'], 'Kayıt alınıyor…');
    const blob = await recording.result;
    if (draft !== edit || !ui['note-editor'].open) return;
    if (!blob.size) throw new Error('Kayıtta ses verisi oluşmadı.');
    edit.voice = blob;
    showVoice(ui['recording-preview'], blob);
    ui['remove-recording'].hidden = false;
    setStatus(ui['recording-status'], 'Ses kaydı eklendi.');
  } catch (error) {
    if (draft === edit) setStatus(ui['recording-status'],
      error.name === 'NotAllowedError' ? 'Mikrofon izni verilmedi.' :
      error.name === 'NotFoundError' ? 'Kullanılabilir mikrofon bulunamadı.' : error.message);
  } finally {
    if (draft === edit) {
      recording = undefined;
      ui['record-note'].disabled = false;
      ui['record-note'].textContent = 'Ses kaydet';
      ui['save-note'].disabled = false;
    }
  }
}

for (const button of [ui.choose, ui.replace]) {
  button.addEventListener('click', () => ui.file.click());
}
ui.file.addEventListener('change', () => {
  openFile(ui.file.files[0]);
  ui.file.value = '';
});
ui.example.addEventListener('click', () => {
  void openBook(async () => {
    const response = await fetch('/ornek.pdf');
    if (!response.ok) throw new Error('Örnek PDF açılamadı.');
    return new Uint8Array(await response.arrayBuffer());
  }, 'Kıyıda Bir Sabah.pdf');
});
ui.drop.addEventListener('dragover', (event) => {
  event.preventDefault();
  ui.drop.classList.add('dragging');
});
ui.drop.addEventListener('dragleave', (event) => {
  if (!ui.drop.contains(event.relatedTarget)) ui.drop.classList.remove('dragging');
});
ui.drop.addEventListener('drop', (event) => {
  event.preventDefault();
  ui.drop.classList.remove('dragging');
  openFile(event.dataTransfer.files[0]);
});
ui.previous.addEventListener('click', () => navigate(pageNumber - 1));
ui.next.addEventListener('click', () => navigate(pageNumber + 1));
ui['page-input'].addEventListener('change', () => navigate(ui['page-input'].value));
ui['page-input'].addEventListener('keydown', (event) => {
  if (event.key === 'Enter') ui['page-input'].blur();
});
ui.play.addEventListener('click', togglePlayback);
ui.reset.addEventListener('click', () => {
  stopReading();
  if (visiblePage?.parts.length) void playFromPage();
});
ui.speed.addEventListener('change', () => { audio.playbackRate = Number(ui.speed.value); });
ui.volume.addEventListener('input', () => { audio.volume = Number(ui.volume.value); });
for (const event of ['loadedmetadata', 'durationchange', 'timeupdate', 'seeking']) {
  audio.addEventListener(event, updateTimeline);
}
ui.seek.addEventListener('input', () => { audio.currentTime = Number(ui.seek.value); });
ui['download-clip'].addEventListener('click', () => {
  if (latestClip) downloadFile(latestClip.blob, latestClip.name);
});
ui['download-book'].addEventListener('click', () => void exportBook());
ui['add-note'].addEventListener('click', openNoteEditor);
ui['close-editor'].addEventListener('click', () => ui['note-editor'].close());
ui['note-form'].addEventListener('submit', saveNote);
ui['view-notes'].addEventListener('click', () => ui['notes-dialog'].showModal());
ui['record-note'].addEventListener('click', () => void toggleRecording());
ui['remove-recording'].addEventListener('click', () => {
  if (draft) delete draft.voice;
  showVoice(ui['recording-preview']);
  ui['remove-recording'].hidden = true;
  setStatus(ui['recording-status'], '');
});
ui['note-editor'].addEventListener('close', () => {
  draft = undefined;
  recording?.stop();
  recording = undefined;
  ui['record-note'].disabled = false;
  ui['record-note'].textContent = 'Ses kaydet';
  ui['save-note'].disabled = false;
  ui['remove-recording'].hidden = true;
  showVoice(ui['recording-preview']);
  setStatus(ui['recording-status'], '');
});
ui['notes-dialog'].addEventListener('close', () => showVoice(ui['note-audio']));
narrow.addEventListener('change', updateSpread);
ui.spread.addEventListener('keydown', (event) => {
  if (event.target !== ui.spread || !book) return;
  const spread = openSpread(pageNumber, book.numPages, singlePageMode());
  const target = {
    ArrowLeft: pageNumber - 1,
    ArrowRight: pageNumber + 1,
    PageUp: spread.previous,
    PageDown: spread.next,
  }[event.key];
  if (target == null) return;
  event.preventDefault();
  if (target >= 1 && target <= book.numPages) navigate(target);
});
ui['spread-toggle'].addEventListener('click', () => {
  showSpread = !showSpread;
  ui['spread-toggle'].setAttribute('aria-pressed', showSpread);
  ui['spread-toggle'].textContent = showSpread ? 'Tek sayfa' : 'Çift sayfa';
  updateSpread();
});
ui['view-mode'].addEventListener('click', () => {
  showOriginal = !showOriginal;
  ui['view-mode'].setAttribute('aria-pressed', showOriginal);
  ui['view-mode'].textContent = showOriginal ? 'Kitap görünümü' : 'PDF görünümü';
  ui.sheet.hidden = !showOriginal;
  ui['reading-surface'].classList.toggle('source-view', showOriginal);
  updateSpread();
  if (showOriginal && visiblePage) void renderOriginal(visiblePage.page);
});
