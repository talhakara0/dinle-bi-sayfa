import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import './style.css';
import { alignTimings, tokenize, wordAt } from './word-timing.js';
import { openDiskWave, WAV_DATA_LIMIT, WAV_PART_LIMIT } from './wave.js';
import { noteContext } from './note-context.js';
import { loadNotes, pdfKey, saveBookNote } from './note-store.js';
import { recordVoice, releaseMicrophone } from './voice-note.js';
import { openSpread } from './book-spread.js';
import { readPdfPage } from './pdf-pages.js';
import { analyzeBook } from './book-analysis.js';
import { chapterKey, compareLocation } from './chapters.js';
import { chapterDownloads } from './chapter-downloads.js';
import { SAMPLE_RATE } from './narration-index.js';
import { prepareWavePart } from './wav-download.js';
import { NarrationAudio } from './narration-audio.js';
import { completeClip, openClip, prefetchClip } from './speech-client.js';

let pdfEngine;
function loadPdfEngine() {
  pdfEngine ??= import('pdfjs-dist').then(({ getDocument, GlobalWorkerOptions }) => {
    GlobalWorkerOptions.workerSrc = workerUrl;
    return getDocument;
  }).catch((error) => {
    pdfEngine = undefined;
    throw error;
  });
  return pdfEngine;
}

const ids = [
  'welcome', 'drop', 'choose', 'replace', 'example', 'file', 'file-status',
  'reader', 'filename', 'previous', 'next', 'page-input', 'page-total',
  'page-canvas', 'sheet', 'play', 'speed', 'player-status', 'reset', 'page-text',
  'download-clip', 'download-book', 'download-book-label', 'download-book-next', 'download-status',
  'elapsed', 'seek', 'duration', 'timing-progress',
  'add-note', 'view-notes', 'note-count', 'note-editor', 'note-form', 'close-editor',
  'note-location', 'note-quote', 'note-body', 'note-error', 'save-note',
  'notes-dialog', 'notes-empty', 'notes-list', 'notes-status',
  'record-note', 'remove-recording', 'recording-preview', 'recording-status', 'note-audio',
  'view-mode', 'reading-surface', 'spread', 'active-leaf', 'active-folio',
  'facing-leaf', 'facing-folio', 'facing-text',
  'player-title', 'player-page', 'volume',
  'pagination', 'book-details', 'spread-toggle',
  'view-chapters', 'chapter-count', 'chapters-dialog', 'chapters-book', 'chapter-search',
  'chapters-source', 'chapters-empty', 'chapters-list', 'timeline-status',
  'chapter-options', 'chapter-subheadings',
  'chapter-export', 'chapter-export-title', 'chapter-export-status',
  'chapter-export-save', 'chapter-export-next', 'chapter-export-cancel',
];
const ui = Object.fromEntries(ids.map((id) => [id, document.getElementById(id)]));
const audio = new NarrationAudio();
const narrow = matchMedia('(max-width: 780px)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

let book;
let bookId;
let pageNumber = 1;
let visiblePage;
let renderVersion = 0;
let canvasVersion = 0;
let canvasTask;
let loadVersion = 0;
let pendingLoad;
let run;
let position = { page: 1, part: 0, offset: 0 };
let timeline;
let earlyDuration = 0;
let analysis;
let chapters;
let downloadRanges = [];
let displayedChapters = [];
let chapterRows = [];
let chapterObserver;
let chapterSearchFrame;
const chapterSearchKeys = new WeakMap();
let indexedPages;
let scrubbing = false;
let latestClip;
let exportState;
let notes = [];
let draft;
let recording;
let showOriginal = false;
let showSpread = false;
let pageTurn;
const pageCache = new Map();

function setStatus(element, message) {
  const text = String(message);
  if (element.textContent !== text) element.textContent = text;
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
  updateChapterPlayback();
}

function clockTime(seconds) {
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const hours = Math.floor(whole / 3600);
  if (hours) return `${hours}:${String(Math.floor(whole / 60) % 60).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function playbackPosition() {
  return { ...position, offset: run?.active ? audio.currentTime : position.offset };
}

function updateTimeline() {
  const indexedDuration = timeline?.duration ?? 0;
  const duration = timeline?.duration ?? earlyDuration;
  const { page, part, offset } = playbackPosition();
  const elapsed = timeline ? timeline.position(page, part, offset) : offset;
  ui.seek.disabled = !indexedDuration;
  ui.seek.max = indexedDuration;
  if (!scrubbing) {
    ui.seek.value = indexedDuration ? elapsed : 0;
    setStatus(ui.elapsed, clockTime(elapsed));
  }
  setStatus(ui.duration, duration ? `${timeline?.measured ? '' : '≈'}${clockTime(duration)}` : '—');
  ui.seek.setAttribute('aria-valuetext', `${ui.elapsed.textContent} / ${ui.duration.textContent}`);
}

function stopReading() {
  position = playbackPosition();
  run?.controller.abort();
  run = undefined;
  audio.reset();
  updateTimeline();
  ui['page-text'].querySelector('.current')?.classList.remove('current');
  updateControls();
}

function startAnalysis(document) {
  analysis?.abort();
  const controller = new AbortController();
  analysis = controller;
  chapters = undefined;
  downloadRanges = [];
  indexedPages = undefined;
  timeline = undefined;
  earlyDuration = 0;
  scrubbing = false;
  ui['chapter-search'].value = '';
  ui['chapter-subheadings'].checked = false;
  setStatus(ui['timeline-status'], 'Toplam kitap süresi hesaplanıyor.');
  ui['timing-progress'].hidden = true;
  ui.duration.title = ui['timeline-status'].textContent;
  renderChapters();
  updateTimeline();
  renderBookDownload();
  void analyzeBook(document, bookId, controller.signal, {
    pages(pages) {
      indexedPages = pages;
    },
    estimate(seconds) {
      earlyDuration = seconds;
      setStatus(ui['timeline-status'], 'Örnek sayfalardan yaklaşık kitap süresi.');
      ui.duration.title = ui['timeline-status'].textContent;
      updateTimeline();
      renderBookDownload();
    },
    chapters(result) {
      chapters = result;
      downloadRanges = result.complete ? chapterDownloads(result.entries, document.numPages) : [];
      renderChapters();
    },
    timeline(result) {
      timeline = result;
      const status = result.duration
        ? result.measured ? 'Toplam kitap süresi.' : 'Yaklaşık kitap süresi. Kesin süre hesaplanıyor.'
        : 'Bu PDF’de seslendirilebilir metin bulunamadı.';
      setStatus(ui['timeline-status'], status);
      ui.duration.title = status;
      const progress = Math.floor(result.progress * 100);
      ui['timing-progress'].hidden = result.measured || !progress;
      ui['timing-progress'].title = 'Kesin süre hesabının ilerlemesi';
      setStatus(ui['timing-progress'], `%${progress}`);
      updateTimeline();
      renderBookDownload();
      updateChapterDurations();
    },
  }).catch(() => {
    if (controller.signal.aborted) return;
    if (!chapters?.complete) {
      chapters = { ...chapters, complete: true, entries: chapters?.entries ?? [] };
      downloadRanges = chapterDownloads(chapters.entries, document.numPages);
      renderChapters();
      renderBookDownload();
    }
    setStatus(ui['timeline-status'], 'Kitabın kesin süresi hesaplanamadı.');
    ui.duration.title = ui['timeline-status'].textContent;
    ui['timing-progress'].hidden = true;
  });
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

function getPage(number, source = book) {
  if (book !== source) return readPdfPage(source, number);
  if (!pageCache.has(number)) {
    const indexed = indexedPages?.[number - 1];
    const entry = indexed ? source.getPage(number).then((page) => ({ page, parts: indexed.texts })) : readPdfPage(source, number);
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
  canvasTask?.cancel();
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
    const task = page.render({ canvas, viewport });
    canvasTask = task;
    await task.promise;
    if (version !== canvasVersion) return;
    ui['page-canvas'].replaceWith(canvas);
    ui['page-canvas'] = canvas;
  } catch (error) {
    if (error?.name !== 'RenderingCancelledException' && version === canvasVersion) {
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
  canvasTask?.cancel();
  canvasTask = undefined;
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
  if (pendingLoad) void pendingLoad.destroy().catch(() => {});
  pendingLoad = undefined;
  stopReading();
  setFileStatus('PDF açılıyor…');
  let task;
  try {
    const [getDocument, bytes] = await Promise.all([loadPdfEngine(), data()]);
    if (version !== loadVersion) return;
    const keyPending = pdfKey(bytes);
    task = getDocument({
      data: bytes,
      cMapUrl: '/pdf-assets/cmaps/',
      standardFontDataUrl: '/pdf-assets/standard_fonts/',
      wasmUrl: '/pdf-assets/wasm/',
      iccUrl: '/pdf-assets/iccs/',
      isEvalSupported: false,
    });
    pendingLoad = task;
    const [loaded, key] = await Promise.all([task.promise, keyPending]);
    if (version !== loadVersion) {
      await task.destroy();
      return;
    }
    const oldBook = book;
    const notesPending = loadNotes(key).then((stored) => ({ stored, warning: '' }), () => ({
      stored: [], warning: 'Tarayıcıdaki notlar açılamadı.',
    }));
    let firstReadablePage;
    for (let number = 1; number <= loaded.numPages && version === loadVersion; number += 1) {
      const result = await readPdfPage(loaded, number).catch(() => undefined);
      if (result?.parts.length) {
        firstReadablePage = { number, result };
        break;
      }
    }
    if (version !== loadVersion) {
      await task.destroy();
      return;
    }
    stopReading();
    exportState?.controller?.abort();
    releaseExport(exportState);
    exportState = undefined;
    renderChapterExport();
    latestClip = undefined;
    ui['download-clip'].disabled = true;
    bookId = key;
    notes = [];
    setStatus(ui['note-count'], 0);
    ui['view-notes'].disabled = ui['add-note'].disabled = true;
    void notesPending.then(({ stored, warning }) => {
      if (book !== loaded) return;
      notes = stored;
      setStatus(ui['note-count'], notes.length);
      setStatus(ui['notes-status'], warning);
      ui['notes-status'].hidden = !warning;
      ui['view-notes'].disabled = ui['add-note'].disabled = false;
    });
    book = loaded;
    pendingLoad = undefined;
    const startPage = firstReadablePage?.number ?? 1;
    position = { page: startPage, part: 0, offset: 0 };
    pageCache.clear();
    if (firstReadablePage) pageCache.set(startPage, Promise.resolve(firstReadablePage.result));
    ui.filename.textContent = name.replace(/\.pdf$/iu, '');
    setStatus(ui['book-details'], `PDF · ${loaded.numPages} sayfa`);
    setStatus(ui['player-title'], ui.filename.textContent);
    ui['page-input'].max = loaded.numPages;
    ui.welcome.hidden = true;
    ui.reader.hidden = false;
    ui.replace.hidden = false;
    ui.pagination.hidden = false;
    setFileStatus('');
    const firstPage = showPage(startPage);
    startAnalysis(loaded);
    if (oldBook) void oldBook.loadingTask.destroy().catch(() => {});
    await firstPage;
  } catch (error) {
    if (task) void task.destroy().catch(() => {});
    if (version !== loadVersion) return;
    setFileStatus(error?.name === 'PasswordException'
      ? 'Bu PDF şifreli. Kilidi açılmış bir PDF seç.'
      : 'PDF açılamadı. Geçerli bir PDF dosyası seçip tekrar dene.');
  } finally {
    if (pendingLoad === task) pendingLoad = undefined;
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
  void moveTo({ page: number, part: 0, offset: 0 });
}

async function moveTo(target, resume = false, end) {
  stopReading();
  position = target;
  updateTimeline();
  updateChapterPlayback();
  let result = pageNumber === target.page && visiblePage ? visiblePage : await showPage(target.page);
  while (end && result && position === target && !result.parts.length) {
    const next = { page: target.page + 1, part: 0, offset: 0 };
    if (compareLocation(next, end) >= 0) return;
    target = position = next;
    result = await showPage(target.page);
  }
  if (!result || position !== target || !result.parts.length) return;
  if (!result.parts[target.part]) position = { page: target.page, part: 0, offset: 0 };
  const transcript = ui['page-text'];
  const paragraph = transcript.children[position.part];
  if (paragraph) transcript.scrollTop += paragraph.getBoundingClientRect().top - transcript.getBoundingClientRect().top;
  if (resume) void playFromPage(position.part, position.offset);
}

function needsChapterDownloads() {
  const duration = timeline?.duration ?? earlyDuration;
  const threshold = timeline?.measured ? WAV_DATA_LIMIT : WAV_DATA_LIMIT * 0.9;
  return duration * SAMPLE_RATE * 2 > threshold;
}

function renderBookDownload() {
  const current = exportState?.target.kind === 'book' ? exportState : undefined;
  ui['download-book'].disabled = !current && !chapters?.complete && !earlyDuration && book?.numPages > 40;
  ui['download-book-next'].hidden = !(current?.saved && current.next);
  ui['download-status'].hidden = !current?.message;
  setStatus(ui['download-status'], current?.message ?? '');
  setStatus(ui['download-book-label'], current?.controller ? 'İndirmeyi iptal et'
    : current?.blob ? 'WAV dosyasını indir'
    : needsChapterDownloads() ? 'Bölümleri WAV indir' : 'Kitabı WAV indir');
}

function renderChapterExport() {
  const current = exportState?.target.kind === 'chapter' ? exportState : undefined;
  ui['chapter-export'].hidden = !current;
  ui['chapter-export-save'].hidden = !current?.blob;
  ui['chapter-export-next'].hidden = !(current?.saved && current.next);
  ui['chapter-export-cancel'].hidden = !current?.controller;
  setStatus(ui['chapter-export-title'], current?.target.title ?? '');
  setStatus(ui['chapter-export-status'], current?.message ?? '');
  for (const button of ui['chapters-list'].querySelectorAll('.chapter-wav')) {
    button.disabled = Boolean(exportState?.controller);
  }
}

function refreshDownloads() {
  renderBookDownload();
  renderChapterExport();
}

function releaseExport(state) {
  if (!state?.dispose) return;
  if (state.saved) setTimeout(state.dispose, 35_000);
  else void state.dispose();
}

function saveExport() {
  if (!exportState?.blob) return;
  downloadFile(exportState.blob, exportState.name);
  exportState.saved = true;
  refreshDownloads();
}

function continueExport() {
  if (!exportState?.next || !exportState.saved) return;
  void exportWave(exportState.target, exportState.next, exportState.sequence + 1);
}

async function exportWave(target, cursor = target.start, sequence = 1) {
  if (exportState?.controller || !book) return;
  const source = book;
  const previous = sequence > 1 ? exportState : undefined;
  if (!previous) releaseExport(exportState);
  const controller = new AbortController();
  const state = { target, sequence, controller, message: 'Ses hazırlanıyor…' };
  exportState = state;
  refreshDownloads();
  if (target.kind === 'chapter' && ui['chapters-dialog'].open) {
    ui['chapter-export'].scrollIntoView({ block: 'nearest' });
  }
  const { signal } = controller;
  const wav = await openDiskWave();
  try {
    signal.throwIfAborted();
    const { blob, next } = await prepareWavePart(cursor, target.end, {
      signal,
      wav,
      limit: target.kind === 'book' && wav.onDisk ? WAV_DATA_LIMIT : WAV_PART_LIMIT,
      readParts: async (page) => (await getPage(page, source)).parts,
      speak: async (text, signal) => (await completeClip(text, signal)).blob,
      onPage(page, last) {
        if (target.kind === 'book' && needsChapterDownloads()) {
          throw new Error('Kitap tek WAV sınırını aşıyor. Bölümleri WAV indir düğmesini kullan.');
        }
        state.message = `PDF sayfası ${page} / ${last} seslendiriliyor…`;
        setStatus(target.kind === 'book' ? ui['download-status'] : ui['chapter-export-status'], state.message);
      },
    });
    signal.throwIfAborted();
    const part = next || sequence > 1 ? ` - parça ${sequence}` : '';
    releaseExport(previous);
    Object.assign(state, {
      blob, next, dispose: () => wav.dispose(), name: `${target.filename}${part}.wav`,
      message: part ? `${sequence}. parça hazır.` : target.kind === 'book'
        ? 'Kitabın WAV dosyası hazır.' : 'Bölümün WAV dosyası hazır.',
    });
  } catch (error) {
    await wav.dispose();
    if (exportState !== state) {
      releaseExport(previous);
      return;
    }
    const message = signal.aborted ? 'İndirme iptal edildi.' : error.message;
    if (previous) exportState = previous;
    exportState.message = message;
  } finally {
    if (exportState === state || (previous && exportState === previous)) {
      delete exportState.controller;
      refreshDownloads();
    }
  }
}

function downloadBook() {
  if (exportState?.target.kind === 'book') {
    if (exportState.controller) return exportState.controller.abort();
    if (exportState.blob) return saveExport();
  }
  if (needsChapterDownloads() || exportState?.controller) {
    openChapters();
    return;
  }
  if (!book) return;
  const filename = ui.filename.textContent;
  void exportWave({
    kind: 'book', filename, start: { page: 1, part: 0 }, end: { page: book.numPages + 1, part: 0 },
  });
}

function followWords(paragraph, ranges) {
  let frame;
  let highlighted;
  const spans = new Map([...paragraph.querySelectorAll('[data-token]')].map((node) => [Number(node.dataset.token), node]));
  const draw = () => {
    const current = wordAt(ranges, audio.currentTime * 1000);
    const next = current ? spans.get(current.token) : null;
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
  function pause() { cancelAnimationFrame(frame); }
  function start() {
    pause();
    draw();
  }
  if (!audio.paused) start();
  audio.addEventListener('playing', start);
  audio.addEventListener('pause', pause);
  return () => {
    pause();
    audio.removeEventListener('playing', start);
    audio.removeEventListener('pause', pause);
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
    return Promise.resolve({ number, index: index + 1, text: parts[index + 1] });
  }

  const next = (async () => {
    for (let target = number + 1; target <= source.numPages; target += 1) {
      signal.throwIfAborted();
      const result = await getPage(target);
      signal.throwIfAborted();
      if (result.parts.length) {
        return { number: target, index: 0, text: result.parts[0] };
      }
    }
  })();
  next.catch(() => {});
  return next;
}

async function playFromPage(
  firstIndex = position.page === pageNumber ? position.part : 0,
  startAt = position.page === pageNumber ? position.offset : 0,
) {
  if (!visiblePage?.parts[firstIndex]) return;
  void audio.activate().catch(() => {});
  const source = book;
  stopReading();
  const session = { controller: new AbortController(), paused: false, active: false };
  run = session;
  const { signal } = session.controller;
  updateControls();

  let entry = { number: pageNumber, index: firstIndex, text: visiblePage.parts[firstIndex] };
  try {
    while (entry) {
      signal.throwIfAborted();
      position = { page: entry.number, part: entry.index, offset: startAt };
      updateTimeline();
      updateChapterPlayback();
      if (entry.number !== pageNumber) {
        if (!await showPage(entry.number)) {
          throw new Error('Sonraki sayfa açılamadı.');
        }
        signal.throwIfAborted();
      }
      setStatus(ui['player-status'], `${entry.number}. sayfanın sesi hazırlanıyor…`);
      const clip = await openClip(entry.text, signal);
      const { timings, samples } = clip;
      signal.throwIfAborted();
      if (timeline && Number.isSafeInteger(samples)) {
        timeline.setSamples(entry.number, entry.index, samples);
        timeline.reflow();
        updateChapterDurations();
      }
      latestClip = undefined;
      ui['download-clip'].disabled = true;
      const clipName = `${ui.filename.textContent} - sayfa ${entry.number} bölüm ${entry.index + 1}.wav`;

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
        audio.reset();
        audio.playbackRate = Number(ui.speed.value);
        audio.currentTime = startAt;
        startAt = 0;
        const ended = waitForAudio(signal);
        ended.catch(() => {});
        const first = Promise.withResolvers();
        void clip.pump((pcm) => {
          signal.throwIfAborted();
          audio.append(pcm);
          first.resolve();
        }).then(({ blob }) => {
          if (signal.aborted) return;
          latestClip = { blob, name: clipName };
          ui['download-clip'].disabled = false;
          audio.finish(blob);
        }).catch((error) => {
          first.reject(error);
          if (!signal.aborted && run === session) audio.dispatchEvent(new Event('error'));
        });
        await first.promise;
        await waitForResume(session);
        signal.throwIfAborted();
        session.active = true;
        if (paragraph) stopFollowing = followWords(paragraph, ranges);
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
        updateChapterPlayback();
        const next = followingPart(source, entry.number, visiblePage.parts, entry.index, signal);
        void next.then((upcoming) => {
          if (upcoming && !signal.aborted && !session.paused) prefetchClip(upcoming.text, signal);
        }).catch(() => {});
        await ended;
        signal.throwIfAborted();
        position.offset = audio.currentTime;
        updateTimeline();
        entry = await next;
      } finally {
        session.active = false;
        stopFollowing?.();
        paragraph?.classList.remove('current');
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
      if (run === session && !session.paused) {
        setStatus(ui['player-status'], `${pageNumber}. sayfa okunuyor.`);
        updateChapterPlayback();
      }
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

function updateChapterPlayback() {
  if (!ui['chapters-dialog'].open) return;
  const current = displayedChapters.findLast((entry) => compareLocation(entry, position) <= 0);
  const playing = Boolean(run?.active && !run.paused && !audio.paused);
  for (const { entry, button, playingLabel } of chapterRows) {
    if (entry === current) button.setAttribute('aria-current', 'location');
    else button.removeAttribute('aria-current');
    playingLabel.hidden = entry !== current || !playing;
  }
}

function updateChapterDurations() {
  if (!ui['chapters-dialog'].open) return;
  for (const { entry, end, button, duration, location } of chapterRows) {
    const seconds = timeline && end
      ? timeline.position(end.page, end.part) - timeline.position(entry.page, entry.part)
      : undefined;
    const label = seconds > 0 ? `${timeline.measured ? '' : '≈'}${clockTime(Math.max(1, Math.round(seconds)))}` : '—';
    setStatus(duration, label);
    const startsAt = timeline?.duration ? ` · ${timeline.measured ? '' : '≈'}${clockTime(timeline.position(entry.page, entry.part))}` : '';
    setStatus(location, `Sayfa ${entry.page}${startsAt}`);
    duration.title = seconds === undefined ? 'Bölüm süresi hesaplanıyor' : seconds <= 0 ? 'Seslendirilebilir metin yok'
      : timeline.measured ? 'Bölümün toplam ses süresi' : 'Yaklaşık bölüm süresi';
    button.disabled = seconds === 0;
  }
}

function renderChapters() {
  chapterObserver?.disconnect();
  const ranges = new Map(downloadRanges.map(({ entry, end }) => [entry, end]));
  const entries = ranges.size ? [...ranges.keys()] : chapters?.entries ?? [];
  const root = Math.min(...entries.map(({ depth }) => depth));
  const roots = entries.filter(({ depth }) => depth === root);
  setStatus(ui['chapter-count'], roots.length);
  ui['chapter-count'].hidden = !entries.length;
  ui['chapters-dialog'].setAttribute('aria-busy', String(!chapters?.complete));
  if (!ui['chapters-dialog'].open) return;
  const description = !chapters ? 'Kitap bölümleri aranıyor…' : ranges.size && !chapters.entries.length ? 'Sayfa aralıkları' : {
    outline: 'PDF yer imleri',
    contents: 'İçindekiler sayfasından',
    headings: entries.length ? 'Sayfa başlıklarından' : '',
  }[chapters.source];
  setStatus(ui['chapters-source'], description ?? '');
  const query = chapterKey(ui['chapter-search'].value);
  const hasSubheadings = roots.length < entries.length;
  displayedChapters = query || ui['chapter-subheadings'].checked ? entries : roots;
  const filtered = query ? displayedChapters.filter((entry) => {
    if (!chapterSearchKeys.has(entry)) chapterSearchKeys.set(entry, chapterKey(entry.title));
    return chapterSearchKeys.get(entry).includes(query);
  }) : displayedChapters;
  ui['chapter-options'].hidden = !hasSubheadings;
  ui['chapter-search'].hidden = !entries.length;
  ui['chapters-empty'].hidden = !chapters || Boolean(filtered.length);
  setStatus(ui['chapters-empty'], entries.length
    ? 'Eşleşen bölüm yok.'
    : 'Bu PDF’de ayırt edilebilir bölüm başlığı bulunamadı.');
  chapterRows = [];
  const list = ui['chapters-list'];
  list.replaceChildren();
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'button neutral compact chapter-more';
  more.textContent = 'Daha fazla bölüm göster';
  let cursor = 0;
  function append() {
    list.append(...filtered.slice(cursor, cursor + 40).map(makeRow));
    cursor += 40;
    more.hidden = cursor >= filtered.length;
    if (more.hidden) chapterObserver?.disconnect();
    updateChapterDurations();
    updateChapterPlayback();
  }
  function makeRow(entry) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chapter-button';
    button.style.setProperty('--chapter-indent', `${Math.min(entry.depth, 4) * 0.75}rem`);
    const icon = document.createElement('span');
    icon.className = 'chapter-play-icon';
    icon.setAttribute('aria-hidden', 'true');
    const copy = document.createElement('span');
    copy.className = 'chapter-copy';
    const label = document.createElement('span');
    label.className = 'chapter-title';
    label.textContent = entry.title;
    const location = document.createElement('span');
    location.className = 'chapter-location';
    location.textContent = `Sayfa ${entry.page}`;
    const playingLabel = document.createElement('span');
    playingLabel.className = 'chapter-playing';
    playingLabel.textContent = 'Çalıyor';
    playingLabel.hidden = true;
    const duration = document.createElement('span');
    duration.className = 'chapter-duration';
    duration.textContent = '—';
    copy.append(label, location, playingLabel);
    button.append(icon, copy, duration);
    const end = ranges.get(entry);
    chapterRows.push({ entry, end, button, duration, location, playingLabel });
    button.addEventListener('click', () => {
      void audio.activate().catch(() => {});
      ui['chapters-dialog'].close();
      void moveTo({ page: entry.page, part: entry.part ?? 0, offset: 0 }, true, end ?? { page: book.numPages + 1, part: 0 });
    });
    item.append(button);
    if (end) {
      const download = document.createElement('button');
      download.type = 'button';
      download.className = 'button neutral compact chapter-wav';
      download.textContent = 'WAV';
      download.setAttribute('aria-label', `${entry.title} bölümünü WAV olarak hazırla`);
      download.disabled = Boolean(exportState?.controller);
      download.addEventListener('click', () => {
        const start = { page: entry.page, part: entry.part ?? 0 };
        const filename = `${ui.filename.textContent} - ${entry.title}`;
        void exportWave({ kind: 'chapter', title: entry.title, filename, start, end });
      });
      item.append(download);
    }
    return item;
  }
  const previousMore = list.nextElementSibling;
  if (previousMore?.classList.contains('chapter-more')) previousMore.remove();
  list.after(more);
  more.addEventListener('click', append);
  append();
  if (!more.hidden && typeof IntersectionObserver !== 'undefined') {
    chapterObserver = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && !more.hidden) append();
    }, { root: list.parentElement, rootMargin: '80px' });
    chapterObserver.observe(more);
  }
}

function openChapters() {
  setStatus(ui['chapters-book'], ui.filename.textContent);
  if (!ui['chapters-dialog'].open) ui['chapters-dialog'].showModal();
  renderChapters();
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
  if (note.part !== undefined) void audio.activate().catch(() => {});
  ui['notes-dialog'].close();
  await moveTo({ page: note.page, part: note.part ?? 0, offset: note.time ?? 0 }, note.part !== undefined);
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
  if (visiblePage?.parts.length) void playFromPage(0, 0);
});
ui.speed.addEventListener('change', () => { audio.playbackRate = Number(ui.speed.value); });
ui.volume.addEventListener('input', () => { audio.volume = Number(ui.volume.value); });
for (const event of ['loadedmetadata', 'durationchange', 'timeupdate', 'seeking']) {
  audio.addEventListener(event, updateTimeline);
}
ui.seek.addEventListener('input', () => {
  scrubbing = true;
  setStatus(ui.elapsed, clockTime(Number(ui.seek.value)));
  ui.seek.setAttribute('aria-valuetext', `${ui.elapsed.textContent} / ${ui.duration.textContent}`);
});
ui.seek.addEventListener('change', () => {
  scrubbing = false;
  const target = timeline?.locate(Number(ui.seek.value));
  if (!target) return;
  if (run?.active && compareLocation(target, position) === 0) {
    audio.currentTime = target.offset;
    updateTimeline();
    return;
  }
  void moveTo(target, Boolean(run && !run.paused));
});
ui.seek.addEventListener('blur', () => {
  scrubbing = false;
  updateTimeline();
});
ui['download-clip'].addEventListener('click', () => {
  if (latestClip) downloadFile(latestClip.blob, latestClip.name);
});
ui['download-book'].addEventListener('click', downloadBook);
ui['download-book-next'].addEventListener('click', continueExport);
ui['chapter-export-save'].addEventListener('click', saveExport);
ui['chapter-export-next'].addEventListener('click', continueExport);
ui['chapter-export-cancel'].addEventListener('click', () => exportState?.controller?.abort());
ui['add-note'].addEventListener('click', openNoteEditor);
ui['close-editor'].addEventListener('click', () => ui['note-editor'].close());
ui['note-form'].addEventListener('submit', saveNote);
ui['view-notes'].addEventListener('click', () => {
  renderNotes();
  ui['notes-dialog'].showModal();
});
ui['view-chapters'].addEventListener('click', openChapters);
ui['chapters-dialog'].addEventListener('close', () => {
  chapterObserver?.disconnect();
  cancelAnimationFrame(chapterSearchFrame);
});
ui['chapter-search'].addEventListener('input', () => {
  cancelAnimationFrame(chapterSearchFrame);
  chapterSearchFrame = requestAnimationFrame(renderChapters);
});
ui['chapter-subheadings'].addEventListener('change', renderChapters);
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
  if (!showOriginal) {
    canvasVersion += 1;
    canvasTask?.cancel();
    canvasTask = undefined;
  }
});
