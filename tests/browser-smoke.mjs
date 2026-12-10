import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const url = process.env.DINLE_URL ?? 'http://127.0.0.1:8765';
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1300, height: 900 },
    acceptDownloads: true,
    permissions: ['microphone'],
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  async function assertViewportFit(contentSelector) {
    const gaps = await page.evaluate((selector) => {
      const shell = document.querySelector('.app-shell').getBoundingClientRect();
      const content = document.querySelector(selector).getBoundingClientRect();
      return {
        left: shell.left,
        right: innerWidth - shell.right,
        bottom: innerHeight - content.bottom,
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    }, contentSelector);
    assert.ok(gaps.left <= 36 && gaps.right <= 36 && gaps.bottom <= 38, JSON.stringify(gaps));
    assert.equal(gaps.overflow, 0);
  }

  async function openExample() {
    await page.goto(url);
    await assertViewportFit('#drop');
    await page.getByRole('button', { name: 'Örnek PDF’yi aç' }).click();
    await page.waitForSelector('#play:enabled');
    await assertViewportFit('.player');
  }

  async function assertWav(button, minSeconds) {
    const download = page.waitForEvent('download', { timeout: 90_000 });
    await page.locator(button).click();
    const file = await download;
    const data = await readFile(await file.path());
    assert.match(file.suggestedFilename(), /\.wav$/);
    assert.equal(data.toString('ascii', 0, 4), 'RIFF');
    assert.equal(data.readUInt32LE(40), data.length - 44);
    assert.ok((data.length - 44) / 96000 > minSeconds);
    return (data.length - 44) / 96000;
  }

  await openExample();
  await page.waitForFunction(() => document.querySelector('#timeline-status').textContent === 'Toplam kitap süresi.');
  const fullDuration = Number(await page.locator('#seek').getAttribute('max'));
  assert.ok(fullDuration > 20);
  await page.getByRole('button', { name: /^Bölümler/ }).click();
  const desktopPanel = await page.locator('#chapters-dialog').boundingBox();
  assert.ok(desktopPanel.x > 0 && Math.abs(desktopPanel.x + desktopPanel.width - 1300) < 2);
  await page.getByRole('searchbox', { name: 'Bölüm ara' }).fill('mavi');
  const secondChapter = page.locator('.chapter-button').filter({ hasText: 'Mavi Defter' });
  const durationText = await secondChapter.locator('.chapter-duration').textContent();
  assert.match(durationText, /^\d+:\d{2}$/);
  await secondChapter.click();
  await page.waitForFunction(() => document.querySelector('#player-status').textContent === '2. sayfa okunuyor.');
  assert.equal(await page.locator('#page-input').inputValue(), '2');
  assert.ok(Number(await page.locator('#seek').inputValue()) > 0);
  await page.getByRole('button', { name: /^Bölümler/ }).click();
  assert.equal(await secondChapter.getAttribute('aria-current'), 'location');
  await secondChapter.getByText('Çalıyor').waitFor();
  await page.getByRole('button', { name: 'Bölümleri kapat' }).click();
  await page.getByRole('button', { name: 'Duraklat', exact: true }).click();
  await page.getByRole('button', { name: /^Bölümler/ }).click();
  await page.getByRole('button', { name: 'Mavi Defter bölümünü WAV olarak hazırla' }).click();
  await page.locator('#chapter-export-save').waitFor({ timeout: 90_000 });
  const writtenToDisk = await page.evaluate(async () => {
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('wav-exports');
    for await (const [, file] of directory.entries()) {
      if (file.kind === 'file' && (await file.getFile()).size > 44) return true;
    }
    return false;
  });
  assert.equal(writtenToDisk, true);
  const sectionDuration = await assertWav('#chapter-export-save', 1);
  const [minutes, seconds] = durationText.split(':').map(Number);
  assert.equal(minutes * 60 + seconds, Math.round(sectionDuration));
  await page.getByRole('button', { name: 'Bölümleri kapat' }).click();
  await page.locator('#seek').fill('0');
  await page.waitForFunction(() => document.querySelector('#page-text').textContent.includes('Güneş'));
  assert.equal(await page.locator('#page-input').inputValue(), '1');
  assert.equal(await page.locator('#facing-leaf').isHidden(), true);
  await page.getByRole('button', { name: 'Çift sayfa' }).click();
  await page.waitForFunction(() => document.querySelector('#facing-text').textContent.includes('Balıkçı'));
  await page.getByRole('button', { name: 'Tek sayfa' }).click();
  await page.locator('#facing-leaf').waitFor({ state: 'hidden' });
  assert.match(await page.locator('#page-text').innerText(), /Güneş/);
  await page.locator('#play').click();
  await page.waitForSelector('#page-text .spoken', { timeout: 90_000 });
  await page.locator('#add-note').click();
  assert.equal(await page.locator('#play').textContent(), 'Devam et');
  const quote = await page.locator('#note-quote').innerText();
  assert.ok(quote.trim());
  await page.locator('#note-body').fill('Kitap deneme notu.');
  await page.locator('#record-note').click();
  await page.getByText('Kayıt alınıyor…').waitFor();
  await page.waitForTimeout(500);
  await page.locator('#record-note').click();
  await page.waitForFunction(() => document.querySelector('#recording-preview').readyState >= 2);
  await page.locator('#save-note').click();
  await page.getByRole('button', { name: 'Notlarım 1' }).waitFor();
  await assertWav('#download-clip', 0.25);
  console.log('Kelime vurgusu, duraklatma, cümle alıntısı ve bölüm WAV doğrulandı.');

  await openExample();
  await page.getByRole('button', { name: 'Notlarım 1' }).click();
  assert.equal(await page.locator('#notes-list blockquote').innerText(), quote);
  assert.match(await page.locator('#notes-list').innerText(), /Kitap deneme notu/);
  await page.getByRole('button', { name: 'Sesli notu dinle' }).click();
  await page.waitForFunction(() => document.querySelector('#note-audio').currentTime > 0.05);
  await page.getByRole('button', { name: 'Buradan dinle' }).click();
  await page.waitForSelector('#page-text .spoken', { timeout: 90_000 });
  console.log('Yazılı ve sesli notun kalıcılığı ve kaydedilen konumdan okuma doğrulandı.');

  await page.locator('#next').click();
  await page.waitForFunction(() => document.querySelector('#page-text').textContent.includes('Balıkçı'));
  await page.locator('#view-mode').click();
  await page.waitForFunction(() => document.querySelector('canvas').getAttribute('aria-label').startsWith('2.'));
  await page.locator('#view-mode').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#facing-leaf').waitFor({ state: 'hidden' });
  await assertViewportFit('.player');
  await page.locator('#download-book').click();
  await page.getByRole('button', { name: 'WAV dosyasını indir' }).waitFor({ timeout: 90_000 });
  const wavDuration = await assertWav('#download-book', 20);
  assert.ok(Math.abs(fullDuration - wavDuration) < 1 / 48000);
  assert.deepEqual(errors, []);
  console.log('Masaüstü bölüm paneli, doğrudan oynatma ve WAV süreleri doğrulandı.');

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.addInitScript(() => {
    const original = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      return original.apply(this, args).then(() => {
        window.lastNativePlayback = { rate: this.playbackRate, preservesPitch: this.preservesPitch };
      });
    };
  });
  await phone.goto(url);
  await phone.getByRole('button', { name: 'Örnek PDF’yi aç' }).tap();
  await phone.waitForFunction(() => document.querySelector('#timeline-status').textContent === 'Toplam kitap süresi.');
  await phone.getByRole('button', { name: /^Bölümler/ }).tap();
  const mobilePanel = await phone.locator('#chapters-dialog').boundingBox();
  assert.ok(mobilePanel.y > 0 && Math.abs(mobilePanel.y + mobilePanel.height - 844) < 2);
  assert.ok(mobilePanel.width === 390 && mobilePanel.x === 0);
  const mobileChapter = phone.locator('.chapter-button').filter({ hasText: 'Mavi Defter' });
  assert.equal(await mobileChapter.locator('.chapter-duration').textContent(), durationText);
  await mobileChapter.tap();
  assert.equal(await phone.locator('#chapters-dialog').isVisible(), false);
  await phone.waitForFunction(() => document.querySelector('#player-status').textContent === '2. sayfa okunuyor.');
  await phone.waitForSelector('#page-text .spoken');
  await phone.getByRole('button', { name: /^Bölümler/ }).tap();
  await mobileChapter.getByText('Çalıyor').waitFor();
  await phone.getByRole('button', { name: 'Bölümleri kapat' }).tap();
  await phone.locator('#speed').selectOption('1.25');
  await phone.waitForFunction(() => window.lastNativePlayback?.rate === 1.25 && window.lastNativePlayback.preservesPitch);
  await phone.close();
  console.log('390 px dokunmatik mobil alt panel, süre ve dokunarak doğrudan oynatma doğrulandı.');
} finally {
  await browser.close();
}
